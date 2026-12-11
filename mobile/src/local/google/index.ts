// Entry point for direct on-device Google integration (Phase 6).
// Registers Google-backed agent tools and best-effort write-through hooks.

import { agentStateRepo, eventsRepo, settingsRepo } from "../db";
import { setTravelProvider } from "../proactive/engine";
import { registerGoogleHooks, registerGoogleTool } from "../tools/executor";
import { connectGoogle, disconnectGoogle, isGoogleConnected } from "./auth";
import { createGoogleEvent, deleteGoogleEvent, syncCalendarFromGoogle } from "./calendar";
import { readRecentEmails } from "./gmail";
import { getTravelSeconds, getTravelTime, searchPlaces } from "./maps";
import {
  completeGoogleTask,
  createGoogleTask,
  getGoogleTaskId,
  setGoogleTaskId,
  updateGoogleTaskDue,
} from "./tasks";

const NOT_CONNECTED_ERROR = "Conecta tu cuenta de Google en Ajustes para usar esta funcion.";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

let initialized = false;

export function initGoogle(): void {
  // Departure alerts ("prepare / leave now / late") use the last known GPS fix and the Routes API.
  setTravelProvider(async (event) => {
    if (!event.location) return null;
    const state = await agentStateRepo.getUserState();
    if (!state.location) return null;
    return getTravelSeconds({ lat: state.location.lat, lng: state.location.lng }, event.location);
  });
  if (initialized) return;
  initialized = true;

  registerGoogleTool("get_travel_time", async (args) => {
    if (!isGoogleConnected()) return { error: NOT_CONNECTED_ERROR };
    const origin = text(args.origin);
    const destination = text(args.destination);
    if (!origin || !destination) {
      return { error: "origin y destination son obligatorios." };
    }
    try {
      const res = await getTravelTime(origin, destination, text(args.event_start) || null);
      return { ...res };
    } catch (err) {
      return { error: err instanceof Error ? err.message : "No se pudo calcular el traslado." };
    }
  });

  registerGoogleTool("search_places", async (args) => {
    if (!isGoogleConnected()) return { error: NOT_CONNECTED_ERROR };
    const query = text(args.query);
    if (!query) return { error: "query es obligatorio." };
    try {
      const res = await searchPlaces(query, num(args.lat), num(args.lng), text(args.at) || null);
      return { ...res };
    } catch (err) {
      return { error: err instanceof Error ? err.message : "No se pudo buscar lugares." };
    }
  });

  registerGoogleTool("read_recent_emails", async (args) => {
    if (!isGoogleConnected()) return { error: NOT_CONNECTED_ERROR };
    try {
      const maxResults = num(args.max_results) ?? 10;
      const res = await readRecentEmails(maxResults);
      return { ...res };
    } catch (err) {
      return { error: err instanceof Error ? err.message : "No se pudieron leer los correos." };
    }
  });

  registerGoogleHooks({
    async onEventCreated(ev) {
      if (!isGoogleConnected()) return;
      const settings = await settingsRepo.getSettings().catch(() => null);
      const googleId = await createGoogleEvent(ev, settings?.timezone);
      await eventsRepo.upsertEvent({
        id: ev.id,
        google_event_id: googleId,
        summary: ev.summary,
        description: ev.description,
        location: ev.location,
        start_at: ev.start_at,
        end_at: ev.end_at,
        all_day: ev.all_day,
        recurrence: ev.recurrence,
        created_at: ev.created_at,
      });
    },
    async onEventDeleted(googleEventId) {
      if (!isGoogleConnected()) return;
      await deleteGoogleEvent(googleEventId);
    },
    async onTaskCreated({ taskId, title, notes, due }) {
      if (!isGoogleConnected()) return;
      const googleTaskId = await createGoogleTask({ title, notes, due });
      setGoogleTaskId(taskId, googleTaskId);
    },
    async onTaskCompleted(taskId) {
      if (!isGoogleConnected()) return;
      const googleTaskId = getGoogleTaskId(taskId);
      if (!googleTaskId) return;
      await completeGoogleTask(googleTaskId);
    },
    async onTaskRescheduled(taskId, due) {
      if (!isGoogleConnected()) return;
      const googleTaskId = getGoogleTaskId(taskId);
      if (!googleTaskId) return;
      await updateGoogleTaskDue(googleTaskId, due);
    },
  });
}

export {
  connectGoogle,
  disconnectGoogle,
  isGoogleConnected,
  syncCalendarFromGoogle,
  getTravelSeconds,
  getTravelTime,
  searchPlaces,
  readRecentEmails,
};
