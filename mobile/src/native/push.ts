// Web stub. Oportuno is Android-only and notifications are local (see push.native.ts, which Metro prefers on
// device). The cloud version registered FCM web tokens here; that code and its Firebase config were removed.
// These no-ops keep the exports the shared screens import.

export interface PushPrefs {
  enabled: boolean;
  sound: boolean;
  bubble: boolean;
}

const DEFAULT_PREFS: PushPrefs = { enabled: false, sound: false, bubble: false };

export function isPushSupported(): boolean {
  return false;
}

export function getPushPrefs(): PushPrefs {
  return { ...DEFAULT_PREFS };
}

export async function resumePush(): Promise<void> {}
export async function enablePush(_sound: boolean): Promise<boolean> {
  return false;
}
export async function disablePush(): Promise<void> {}
export async function setPushSound(_sound: boolean): Promise<void> {}
export async function offerPushOnce(): Promise<void> {}
export function isBubbleSupported(): boolean {
  return false;
}
export async function setPushBubble(_bubble: boolean): Promise<void> {}
export async function openBubbleSettings(): Promise<void> {}
export async function openBatterySettings(): Promise<void> {}
export async function offerBatteryOnce(): Promise<void> {}
export async function teardownPush(): Promise<void> {}
export async function refreshProactive(): Promise<void> {}
