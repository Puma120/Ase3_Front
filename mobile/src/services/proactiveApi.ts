// Local proactivity data (SQLite). Push registration is gone: notifications are local.

import { agentStateRepo, notificationsRepo } from "../local/db";

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  read: boolean;
  created_at: string;
}

export const heartbeat = () => agentStateRepo.touchUserState();

export const putLocation = (lat: number, lng: number, accuracy?: number | null) =>
  agentStateRepo.updateLocation(lat, lng, accuracy ?? null);

// FCM tokens no longer exist; kept as no-ops so existing callers keep working.
export const registerDevice = async (
  _token: string,
  _platform: "android" | "ios" | "web",
  _sound = false,
  _bubble = false,
): Promise<void> => {};

export const unregisterDevice = async (_token: string): Promise<void> => {};

export const listNotifications = (): Promise<AppNotification[]> =>
  notificationsRepo.listNotifications({ limit: 15 });

export const markAllRead = async (): Promise<void> => {
  await notificationsRepo.markNotificationsRead();
};
