// App/device facts for the diagnostic report (no personal data).
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";

import { isGoogleConnected } from "../local/google/auth";
import { isChatModelReady, isEmbeddingReady } from "../local/llm/modelSetup";
import { getPushPrefs } from "./push";

export async function collectAppInfo(): Promise<Record<string, string>> {
  const safe = <T,>(fn: () => T, fallback: string): string => {
    try {
      return String(fn());
    } catch {
      return fallback;
    }
  };
  return {
    app_version: safe(() => Constants.expoConfig?.version ?? "?", "?"),
    runtime_version: safe(() => Updates.runtimeVersion ?? "?", "?"),
    update_id: safe(() => Updates.updateId ?? "embedded", "?"),
    update_channel: safe(() => Updates.channel ?? "?", "?"),
    embedded_launch: safe(() => Updates.isEmbeddedLaunch, "?"),
    platform: `${Platform.OS} ${String(Platform.Version)}`,
    chat_model_ready: safe(() => isChatModelReady(), "?"),
    embedding_model_ready: safe(() => isEmbeddingReady(), "?"),
    google_connected: safe(() => isGoogleConnected(), "?"),
    notifications: safe(() => {
      const p = getPushPrefs();
      return `enabled=${p.enabled} sound=${p.sound}`;
    }, "?"),
  };
}
