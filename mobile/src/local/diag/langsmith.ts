// LangSmith tracing (the LangChain observability platform). OFF by default: when the user turns it on in
// Settings, each agent turn is sent to LangSmith with its prompts, tool calls and results, so misbehaviour
// can be debugged. That includes personal data, hence the opt-in. Best-effort: never throws, never blocks.

import { isCycleEnabled } from "../cycle/prefs";
import * as Crypto from "expo-crypto";

import { getItem, setItem } from "../../services/localStore";
import { cfg } from "../config";
import type { ChatMessage, ChatResult } from "../llm/llmEngine";
import type { ToolCall, ToolResult } from "../tools/executor";
import { logEvent } from "./log";
import { buildRuns, uuidFromBytes } from "./langsmithBuild";
import type { TraceSpan } from "./langsmithBuild";

const PREF_KEY = "langsmith_enabled";
const DEFAULT_ENDPOINT = "https://api.smith.langchain.com";
const DEFAULT_PROJECT = "ASE3|";
const TIMEOUT_MS = 10_000;

const apiKey = (): string => cfg.langsmithKey();
const project = (): string => cfg.langsmithProject() || DEFAULT_PROJECT;
const endpoint = (): string => (cfg.langsmithEndpoint() || DEFAULT_ENDPOINT).replace(/\/$/, "");

let fetchImpl: typeof fetch | null = null;
/** Test hook. */
export function setLangsmithFetch(fn: typeof fetch | null): void {
  fetchImpl = fn;
}

export function langsmithConfigured(): boolean {
  return apiKey().length > 0;
}
export function getLangsmithPref(): boolean {
  return getItem(PREF_KEY) === "1";
}
export function setLangsmithPref(on: boolean): void {
  setItem(PREF_KEY, on ? "1" : "0");
}
export function isLangsmithEnabled(): boolean {
  return langsmithConfigured() && getLangsmithPref();
}

function newId(): string {
  try {
    return uuidFromBytes(Crypto.getRandomBytes(16));
  } catch {
    return uuidFromBytes(Uint8Array.from({ length: 16 }, () => Math.floor(Math.random() * 256)));
  }
}

async function send(runs: Record<string, unknown>[]): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await (fetchImpl ?? fetch)(`${endpoint()}/runs/batch`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey() },
      body: JSON.stringify({ post: runs }),
      signal: controller.signal,
    });
    if (!res.ok) logEvent("langsmith", `trace rejected status=${res.status}`, "warn");
  } catch (e) {
    logEvent("langsmith", `trace not sent: ${e instanceof Error ? e.message : "error"}`, "warn");
  } finally {
    clearTimeout(timer);
  }
}

export interface TurnTrace {
  llm(cloud: boolean, messages: readonly ChatMessage[], result: ChatResult, start: number, end: number): void;
  tools(calls: readonly ToolCall[], results: readonly ToolResult[], start: number, end: number): void;
  finish(output: string): void;
  fail(error: unknown): void;
}

const NOOP: TurnTrace = { llm() {}, tools() {}, finish() {}, fail() {} };

export function startTurnTrace(info: { message: string; provider: "local" | "cloud"; onboarding: boolean }): TurnTrace {
  // Cycle tracking holds health data: nothing is traced while it is on.
  if (!isLangsmithEnabled() || isCycleEnabled()) return NOOP;
  const start = Date.now();
  const spans: TraceSpan[] = [];
  let done = false;
  const flush = (outputs: Record<string, unknown> | undefined, error?: string) => {
    if (done) return;
    done = true;
    try {
      const runs = buildRuns(
        {
          start,
          end: Date.now(),
          inputs: { message: info.message },
          outputs,
          error,
          metadata: { provider: info.provider, onboarding: info.onboarding, platform: "android" },
        },
        spans,
        project(),
        newId,
      );
      void send(runs);
    } catch {
      // tracing must never affect the app
    }
  };
  return {
    llm(cloud, messages, result, s, e) {
      const model = cloud ? cfg.geminiModel() || "gemini" : "lfm3-1.7b-local";
      spans.push({
        kind: "llm",
        name: model,
        start: s,
        end: e,
        inputs: { messages: messages.map((m) => ({ role: m.role, content: m.content, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) })) },
        outputs: { content: result.content, tool_calls: result.toolCalls.map((c) => ({ name: c.name, arguments: c.arguments })) },
        metadata: {
          ls_provider: cloud ? "google" : "llama.rn",
          ls_model_name: model,
          prompt_tokens: result.metrics.promptTokens,
          cached_tokens: result.metrics.cachedTokens,
          completion_tokens: result.metrics.predictedTokens,
          ttft_ms: result.metrics.ttftMs,
        },
      });
    },
    tools(calls, results, s, e) {
      calls.forEach((c, i) => {
        const r = results[i] as Record<string, unknown> | undefined;
        spans.push({
          kind: "tool",
          name: c.name,
          start: s,
          end: e,
          inputs: { arguments: c.arguments },
          outputs: r ?? {},
          ...(r && typeof r.error === "string" ? { error: r.error } : {}),
        });
      });
    },
    finish(output) {
      flush({ response: output });
    },
    fail(error) {
      flush(undefined, error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    },
  };
}
