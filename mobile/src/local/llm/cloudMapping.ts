// Pure mapping between the app's OpenAI-style messages/tools and the Gemini generateContent REST format.
// No network, no React Native: unit-tested in Node.

import type { ChatMessage } from "./llmEngine";
import type { ToolSpec } from "./toolSpecs";

type Json = Record<string, unknown>;

/** Gemini 3 requires the original functionCall part (with its thoughtSignature and id) to be sent back. */
export type PartsById = Map<string, Json>;

/** Documented escape hatch for functionCall parts the app synthesized (text-recovered calls, old history). */
export const SKIP_SIGNATURE = "skip_thought_signature_validator";

export interface GeminiRequest {
  systemInstruction?: { parts: { text: string }[] };
  contents: { role: "user" | "model"; parts: Json[] }[];
  tools?: { functionDeclarations: Json[] }[];
  toolConfig?: Json;
  generationConfig: Json;
}

function declaration(spec: ToolSpec): Json {
  const f = spec.function;
  const props = Object.keys(f.parameters.properties ?? {});
  const decl: Json = { name: f.name, description: f.description };
  // Gemini rejects an OBJECT schema with no properties: tools without arguments omit `parameters`.
  if (props.length) {
    decl.parameters = {
      type: "object",
      properties: f.parameters.properties,
      ...(f.parameters.required.length ? { required: [...f.parameters.required] } : {}),
    };
  }
  return decl;
}

function parseJsonObject(text: string): Json | null {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

export function toGeminiRequest(
  messages: readonly ChatMessage[],
  options: { tools?: readonly ToolSpec[]; temperature?: number; maxTokens?: number },
  partsById: PartsById,
): GeminiRequest {
  const system: string[] = [];
  const contents: GeminiRequest["contents"] = [];
  const nameById = new Map<string, string>();

  for (const m of messages) {
    if (m.role === "system") {
      if (m.content) system.push(m.content);
    } else if (m.role === "user") {
      contents.push({ role: "user", parts: [{ text: m.content }] });
    } else if (m.role === "assistant") {
      const parts: Json[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.tool_calls ?? []) {
        nameById.set(tc.id, tc.function.name);
        const original = partsById.get(tc.id);
        parts.push(
          original ?? {
            functionCall: { name: tc.function.name, args: parseJsonObject(tc.function.arguments) ?? {}, id: tc.id },
            thoughtSignature: SKIP_SIGNATURE,
          },
        );
      }
      if (parts.length) contents.push({ role: "model", parts });
    } else if (m.role === "tool") {
      const parsed = parseJsonObject(m.content);
      const part: Json = {
        functionResponse: {
          name: nameById.get(m.tool_call_id ?? "") ?? "tool",
          ...(m.tool_call_id ? { id: m.tool_call_id } : {}),
          response: parsed ?? { output: m.content },
        },
      };
      // All results of one round go in a single user turn, in call order.
      const last = contents[contents.length - 1];
      if (last && last.role === "user" && last.parts.every((p) => "functionResponse" in p)) last.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
    }
  }

  const req: GeminiRequest = {
    contents,
    generationConfig: {
      temperature: options.temperature ?? 0.3,
      // Thinking tokens count against the output budget: leave generous room.
      maxOutputTokens: Math.max(1024, (options.maxTokens ?? 400) * 4),
    },
  };
  if (system.length) req.systemInstruction = { parts: [{ text: system.join("\n\n") }] };
  if (options.tools && options.tools.length) {
    req.tools = [{ functionDeclarations: options.tools.map(declaration) }];
    req.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
  }
  return req;
}

export interface ParsedCloudReply {
  content: string;
  toolCalls: { id: string; name: string; rawArguments: string; arguments: Json }[];
  promptTokens: number;
  cachedTokens: number;
  predictedTokens: number;
}

/** Throws a Spanish, user-facing Error when the request was blocked or produced nothing usable. */
export function fromGeminiResponse(json: Json, partsById: PartsById, nextId: () => string): ParsedCloudReply {
  const feedback = json.promptFeedback as { blockReason?: string } | undefined;
  if (feedback?.blockReason) throw new Error("La nube rechazo la solicitud (" + feedback.blockReason + ").");
  const candidate = (json.candidates as { content?: { parts?: Json[] }; finishReason?: string }[] | undefined)?.[0];
  const parts = candidate?.content?.parts ?? [];
  const texts: string[] = [];
  const toolCalls: ParsedCloudReply["toolCalls"] = [];
  for (const part of parts) {
    if (part.thought === true) continue;
    if (typeof part.text === "string") texts.push(part.text);
    const call = part.functionCall as { name?: string; args?: Json; id?: string } | undefined;
    if (call?.name) {
      const id = call.id || nextId();
      const args = call.args && typeof call.args === "object" ? call.args : {};
      toolCalls.push({ id, name: call.name, rawArguments: JSON.stringify(args), arguments: args });
      partsById.set(id, { ...part, functionCall: { ...call, id } });
    }
  }
  const usage = (json.usageMetadata ?? {}) as Json;
  const content = texts.join("").trim();
  if (!content && !toolCalls.length) {
    throw new Error("La nube no devolvio respuesta (" + (candidate?.finishReason ?? "sin motivo") + ").");
  }
  return {
    content,
    toolCalls,
    promptTokens: Number(usage.promptTokenCount ?? 0),
    cachedTokens: Number(usage.cachedContentTokenCount ?? 0),
    predictedTokens: Number(usage.candidatesTokenCount ?? 0),
  };
}
