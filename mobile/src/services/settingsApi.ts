// Local settings (SQLite user_settings). Same contract as the former /auth/users/me/settings.

import { settingsRepo } from "../local/db";
import type { UserSettings } from "../local/db";
import { isGoogleConnected } from "../local/google";

export type { UserSettings };

export function getSettings(): Promise<UserSettings> {
  return settingsRepo.getSettings();
}

export async function getGoogleStatus(): Promise<boolean> {
  return isGoogleConnected();
}

export function updateSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  return settingsRepo.updateSettings(patch);
}
