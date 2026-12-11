// Local identity (SQLite user_settings). No accounts, no JWT: the phone is the user.

import { settingsRepo } from "../local/db";

export interface User {
  id: string;
  email: string;
  full_name: string;
}

export async function getMe(): Promise<User> {
  const identity = await settingsRepo.getUserIdentity();
  return { id: "local", email: identity.email ?? "", full_name: identity.full_name ?? "" };
}
