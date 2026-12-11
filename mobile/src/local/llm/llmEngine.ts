import {
  initLlama,
  type CompletionParams,
  type ContextParams,
  type LlamaContext,
  type NativeCompletionResult,
  type RNLlamaOAICompatibleMessage,
  type TokenData,
  type ToolCall,
} from "llama.rn";

import { cleanModelText } from "./cleanText";
import type { ToolSpec } from "./toolSpecs";

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Assistant turn that requested tools (OpenAI format), needed to replay multi-round tool use. */
  tool_calls?: ChatToolCall[];
  /** Tool turn answering the call with this id. */
  tool_call_id?: string;
}

export interface LoadModelOptions {
  nCtx?: number;
  nBatch?: number;
  nGpuLayers?: number;
  nThreads?: number;
  /** Cross-turn KV prefix cache budget (MiB) for hybrid/recurrent models like LFM3. */
  stateCacheBudgetMb?: number;
  onProgress?: (progress: number) => void;
}

export interface LoadedModelInfo {
  modelPath: string;
  desc: string;
  sizeBytes: number;
  nParams: number;
  isRecurrent: boolean;
  isHybrid: boolean;
  gpu: boolean;
  reasonNoGPU: string;
  jinjaSupported: boolean;
  toolsSupported: boolean;
}

export interface ChatOptions {
  tools?: readonly ToolSpec[];
  toolChoice?: "auto" | "none" | "required";
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** Default false: suppresses reasoning blocks via enable_thinking + thinking_budget_tokens=0. */
  thinking?: boolean;
  /**
   * Default true: keeps KV prefix cache across turns (llama.rn caches matching prefixes
   * automatically; there is no boolean `cache_prompt` flag in NativeCompletionParams).
   * When false, clears KV cache before completion so turns are isolated.
   */
  cachePrompt?: boolean;
  stop?: string[];
  onToken?: (token: string, accumulated: string) => void;
}

export interface ParsedToolCall {
  id?: string;
  name: string;
  rawArguments: string;
  arguments: Record<string, unknown> | null;
  validJson: boolean;
}

export interface ChatMetrics {
  ttftMs: number;
  totalMs: number;
  promptTokens: number;
  cachedTokens: number;
  predictedTokens: number;
  prefillTokensPerSec: number;
  decodeTokensPerSec: number;
  promptMs: number;
  decodeMs: number;
  /** GGUF model size reported by llama.rn (process RSS is not exposed by RN/llama.rn). */
  modelSizeBytes: number;
  stoppedEos: boolean;
  interrupted: boolean;
}

export interface ChatResult {
  content: string;
  rawText: string;
  reasoningContent: string;
  toolCalls: ParsedToolCall[];
  metrics: ChatMetrics;
}

const DEFAULT_N_CTX = 4096;
const DEFAULT_N_BATCH = 512;
const DEFAULT_MAX_TOKENS = 256;
const DEFAULT_STOP_WORDS = [
  "</s>",
  "<|end|>",
  "<|eot_id|>",
  "<|end_of_text|>",
  "<|im_end|>",
  "<|endoftext|>",
];


function parseToolCalls(rawCalls: ToolCall[] | undefined): ParsedToolCall[] {
  if (!rawCalls || rawCalls.length === 0) return [];
  return rawCalls.map((call) => {
    const rawArgs = call.function?.arguments ?? "";
    let parsed: Record<string, unknown> | null = null;
    let validJson = false;
    try {
      const value = rawArgs.trim() === "" ? {} : JSON.parse(rawArgs);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
        validJson = true;
      }
    } catch {
      parsed = null;
      validJson = false;
    }
    return {
      id: call.id,
      name: call.function?.name ?? "",
      rawArguments: rawArgs,
      arguments: parsed,
      validJson,
    };
  });
}

class LocalLlmEngine {
  private context: LlamaContext | null = null;
  private info: LoadedModelInfo | null = null;

  isLoaded(): boolean {
    return this.context !== null;
  }

  getLoadedModelInfo(): LoadedModelInfo | null {
    return this.info;
  }

  async load(modelPath: string, options?: LoadModelOptions): Promise<LoadedModelInfo> {
    if (this.context) {
      await this.unload();
    }

    const params: ContextParams = {
      model: modelPath,
      n_ctx: options?.nCtx ?? DEFAULT_N_CTX,
      n_batch: options?.nBatch ?? DEFAULT_N_BATCH,
      n_gpu_layers: options?.nGpuLayers ?? 0,
      use_mmap: true,
      use_mlock: false,
      use_progress_callback: Boolean(options?.onProgress),
      state_cache_budget_mb: options?.stateCacheBudgetMb ?? 160,
      ...(options?.nThreads ? { n_threads: options.nThreads } : {}),
    };

    const ctx = await initLlama(params, options?.onProgress);
    this.context = ctx;
    this.info = {
      modelPath,
      desc: ctx.model.desc,
      sizeBytes: ctx.model.size,
      nParams: ctx.model.nParams,
      isRecurrent: ctx.model.is_recurrent,
      isHybrid: ctx.model.is_hybrid,
      gpu: ctx.gpu,
      reasonNoGPU: ctx.reasonNoGPU,
      jinjaSupported: ctx.isJinjaSupported(),
      toolsSupported: Boolean(
        ctx.model.chatTemplates.jinja.defaultCaps.tools ||
          ctx.model.chatTemplates.jinja.toolUseCaps?.tools,
      ),
    };
    return this.info;
  }

  async unload(): Promise<void> {
    if (!this.context) return;
    const ctx = this.context;
    this.context = null;
    this.info = null;
    await ctx.release();
  }

  async clearCache(clearData = false): Promise<void> {
    if (!this.context) return;
    await this.context.clearCache(clearData);
  }

  async stop(): Promise<void> {
    if (!this.context) return;
    await this.context.stopCompletion();
  }

  async chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    const ctx = this.context;
    if (!ctx) {
      throw new Error("No LLM model loaded. Call load() first.");
    }

    const thinking = options?.thinking ?? false;
    const cachePrompt = options?.cachePrompt ?? true;
    const maxTokens = options?.maxTokens ?? DEFAULT_MAX_TOKENS;

    if (!cachePrompt) {
      await ctx.clearCache(false);
    }

    // llama.rn forwards extra OpenAI fields (tool_calls, tool_call_id) to the jinja template.
    const oaiMessages = messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    })) as RNLlamaOAICompatibleMessage[];

    const params: CompletionParams = {
      messages: oaiMessages,
      jinja: true,
      n_predict: maxTokens,
      temperature: options?.temperature ?? 0.1,
      top_p: options?.topP ?? 0.95,
      stop: options?.stop ?? DEFAULT_STOP_WORDS,
      enable_thinking: thinking,
      reasoning_format: "auto",
      ...(thinking
        ? {}
        : {
            thinking_budget_tokens: 0,
            chat_template_kwargs: { enable_thinking: false },
          }),
      ...(options?.tools && options.tools.length > 0
        ? {
            tools: [...options.tools],
            tool_choice: options.toolChoice ?? "auto",
          }
        : {}),
    };

    const startedAt = Date.now();
    let firstTokenAt: number | null = null;
    let streamed = "";

    const handleToken = (data: TokenData) => {
      if (firstTokenAt === null) {
        firstTokenAt = Date.now();
      }
      streamed = data.accumulated_text ?? streamed + (data.token ?? "");
      options?.onToken?.(data.token ?? "", streamed);
    };

    const res: NativeCompletionResult = await ctx.completion(params, handleToken);
    const totalMs = Date.now() - startedAt;
    const timings = res.timings;
    const ttftMs =
      firstTokenAt !== null ? firstTokenAt - startedAt : Math.round(timings?.prompt_ms ?? totalMs);

    const rawContent = res.content || res.text || "";
    const content = thinking ? rawContent.trim() : cleanModelText(rawContent);

    return {
      content,
      rawText: res.text ?? "",
      reasoningContent: res.reasoning_content ?? "",
      toolCalls: parseToolCalls(res.tool_calls),
      metrics: {
        ttftMs,
        totalMs,
        promptTokens: timings?.prompt_n ?? res.tokens_evaluated ?? 0,
        cachedTokens: timings?.cache_n ?? res.tokens_cached ?? 0,
        predictedTokens: timings?.predicted_n ?? res.tokens_predicted ?? 0,
        prefillTokensPerSec: timings?.prompt_per_second ?? 0,
        decodeTokensPerSec: timings?.predicted_per_second ?? 0,
        promptMs: timings?.prompt_ms ?? 0,
        decodeMs: timings?.predicted_ms ?? 0,
        modelSizeBytes: this.info?.sizeBytes ?? 0,
        stoppedEos: Boolean(res.stopped_eos),
        interrupted: Boolean(res.interrupted),
      },
    };
  }
}

export const llmEngine = new LocalLlmEngine();
