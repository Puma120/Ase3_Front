// Cloud LLM (Gemini) used instead of the on-device model when the user picks "Nube" in Settings.
// Tools still run locally; only the chat completion goes to Google. The conversation (system prompt, recent
// messages, tool results) is sent to Google while this mode is on.

import { cfg } from "../config";
import { fromGeminiResponse, toGeminiRequest } from "./cloudMapping";
import type { PartsById } from "./cloudMapping";
import type { ChatMessage, ChatOptions, ChatResult } from "./llmEngine";
import { getLlmProvider } from "./provider";

const DEFAULT_MODEL = "gemini-3.8-flash";
const TIMEOUT_MS = 45_000;
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

let fetchImpl: typeof fetch | null = null;
/** Test hook. */
export function setCloudFetch(fn: typeof fetch | null): void {
  fetchImpl = fn;
}

const apiKey = (): string => cfg.geminiKey();
const modelName = (): string => cfg.geminiModel() || DEFAULT_MODEL;

export function isCloudConfigured(): boolean {
  return apiKey().length > 0;
}

// Original functionCall parts (thought signatures) by call id; bounded so it never grows.
const partsById: PartsById = new Map();
let counter = 0;
function remember(): void {
  while (partsById.size > 60) {
    const oldest = partsById.keys().next().value;
    if (oldest === undefined) break;
    partsById.delete(oldest);
  }
}

async function post(url: string, body: string, key: string): Promise<Response> {
  const doFetch = fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function cloudChat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
  const key = apiKey();
  if (!key) throw new Error("Falta la clave de la nube. Cambia a Local en Ajustes.");
  const model = modelName();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = JSON.stringify(
    toGeminiRequest(messages, { tools: options?.tools, temperature: options?.temperature, maxTokens: options?.maxTokens }, partsById),
  );

  const started = Date.now();
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await post(url, body, key);
    } catch (e) {
      if (attempt === 1) throw new Error("No pude conectar con la nube. Revisa tu internet o cambia a Local en Ajustes.");
      res = null;
    }
    if (res && !RETRY_STATUS.has(res.status)) break;
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
  }
  if (!res) throw new Error("No pude conectar con la nube. Revisa tu internet o cambia a Local en Ajustes.");
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = (json.error as { message?: string } | undefined)?.message ?? "";
    throw new Error(`La nube respondio ${res.status}${message ? ": " + message.slice(0, 160) : ""}`);
  }

  const reply = fromGeminiResponse(json, partsById, () => `cloud_${Date.now().toString(36)}_${counter++}`);
  remember();
  const totalMs = Date.now() - started;
  const secs = totalMs / 1000 || 1;
  return {
    content: reply.content,
    rawText: reply.content,
    reasoningContent: "",
    toolCalls: reply.toolCalls.map((c) => ({ id: c.id, name: c.name, rawArguments: c.rawArguments, arguments: c.arguments, validJson: true })),
    metrics: {
      ttftMs: totalMs,
      totalMs,
      promptTokens: reply.promptTokens,
      cachedTokens: reply.cachedTokens,
      predictedTokens: reply.predictedTokens,
      prefillTokensPerSec: 0,
      decodeTokensPerSec: Number((reply.predictedTokens / secs).toFixed(1)),
      promptMs: 0,
      decodeMs: totalMs,
      modelSizeBytes: 0,
      stoppedEos: true,
      interrupted: false,
    },
  };
}

export { getLlmProvider };
