// Build-time configuration. A value comes from process.env when it is set (Metro inlines the literal
// `process.env.EXPO_PUBLIC_*` reads) and otherwise from src/config/embeddedEnv.ts, which scripts/embedEnv.mjs
// generates from .env. The fallback exists because `eas update --environment` ignores .env files.
import { EMBEDDED } from "../config/embeddedEnv";

const embedded = EMBEDDED as Partial<Record<string, string>>;
// An explicitly empty process value (used by tests to simulate "no key") wins over the embedded one.
const pick = (fromProcess: string | undefined, key: string): string => (fromProcess ?? embedded[key] ?? "").trim();

// Static property access on purpose: Metro only inlines process.env.EXPO_PUBLIC_X written literally.
export const cfg = {
  googleClientId: (): string => pick(process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID, "EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID"),
  mapsKey: (): string => pick(process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY, "EXPO_PUBLIC_GOOGLE_MAPS_API_KEY"),
  geminiKey: (): string => pick(process.env.EXPO_PUBLIC_GEMINI_API_KEY, "EXPO_PUBLIC_GEMINI_API_KEY"),
  geminiModel: (): string => pick(process.env.EXPO_PUBLIC_GEMINI_MODEL, "EXPO_PUBLIC_GEMINI_MODEL"),
  langsmithKey: (): string => pick(process.env.EXPO_PUBLIC_LANGSMITH_API_KEY, "EXPO_PUBLIC_LANGSMITH_API_KEY"),
  langsmithProject: (): string => pick(process.env.EXPO_PUBLIC_LANGSMITH_PROJECT, "EXPO_PUBLIC_LANGSMITH_PROJECT"),
  langsmithEndpoint: (): string => pick(process.env.EXPO_PUBLIC_LANGSMITH_ENDPOINT, "EXPO_PUBLIC_LANGSMITH_ENDPOINT"),
};
