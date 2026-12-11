// Google Tasks v1 REST client (@default list) with localTaskId -> googleTaskId map in localStore.

import { getJSON, setJSON } from "../../services/localStore";
import { googleFetch } from "./auth";

const TASKS_BASE = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks";
const TASK_MAP_KEY = "google_task_map";

type TaskIdMap = Record<string, string>;

export function getGoogleTaskId(localTaskId: string): string | null {
  const map = getJSON<TaskIdMap>(TASK_MAP_KEY, {});
  return typeof map[localTaskId] === "string" ? map[localTaskId] : null;
}

export function setGoogleTaskId(localTaskId: string, googleTaskId: string): void {
  const map = getJSON<TaskIdMap>(TASK_MAP_KEY, {});
  map[localTaskId] = googleTaskId;
  setJSON(TASK_MAP_KEY, map);
}

/** Google Tasks only stores the calendar date for `due`: YYYY-MM-DDT00:00:00.000Z. */
function formatTaskDue(due: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(due.trim());
  if (m) return `${m[1]}T00:00:00.000Z`;
  const d = new Date(due);
  if (!Number.isNaN(d.getTime())) {
    return `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;
  }
  return due;
}

export interface CreateGoogleTaskInput {
  title: string;
  notes?: string;
  due?: string;
}

export async function createGoogleTask(
  input: CreateGoogleTaskInput,
  fetchOverride?: typeof fetch,
): Promise<string> {
  const body: Record<string, string> = {
    title: input.title,
    notes: input.notes ?? "",
  };
  if (input.due) {
    body.due = formatTaskDue(input.due);
  }
  const res = await googleFetch(
    TASKS_BASE,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    fetchOverride,
  );
  const data = (await res.json()) as { id?: string };
  if (!data.id) throw new Error("Google Tasks no devolvio id de la tarea.");
  return data.id;
}

export async function completeGoogleTask(
  googleTaskId: string,
  fetchOverride?: typeof fetch,
): Promise<void> {
  await googleFetch(
    `${TASKS_BASE}/${encodeURIComponent(googleTaskId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "completed" }),
    },
    fetchOverride,
  );
}

export async function updateGoogleTaskDue(
  googleTaskId: string,
  due: string,
  fetchOverride?: typeof fetch,
): Promise<void> {
  await googleFetch(
    `${TASKS_BASE}/${encodeURIComponent(googleTaskId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ due: formatTaskDue(due) }),
    },
    fetchOverride,
  );
}
