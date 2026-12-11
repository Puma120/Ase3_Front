// Which brain answers: the on-device model ("local") or Gemini in the cloud ("cloud"). Persisted per device.
// With no explicit choice the cloud is the default whenever this build carries its key.
import { getItem, setItem } from "../../services/localStore";
import { cfg } from "../config";

export type LlmProvider = "local" | "cloud";

const KEY = "llm_provider";

export function getLlmProvider(): LlmProvider {
  const stored = getItem(KEY);
  if (stored === "local" || stored === "cloud") return stored;
  return cfg.geminiKey() ? "cloud" : "local";
}

export function setLlmProvider(provider: LlmProvider): void {
  setItem(KEY, provider);
}
