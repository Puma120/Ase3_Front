// Local agent loop: memory context -> LLM (tools) -> tool round(s) -> reply, all on-device.
// Replaces back/agent_service (graph/nodes.py + api/routes/chat.py).

import {
  chatMessagesRepo,
  eventsRepo,
  profileRepo,
  settingsRepo,
} from "../db";
import { logError, logEvent } from "../diag/log";
import { cleanModelText } from "../llm/cleanText";
import { releaseEmbedder } from "../llm/embedder";
import { isCycleEnabled } from "../cycle/prefs";
import { CYCLE_TOOL_SPECS } from "../cycle/tools";
import { startTurnTrace } from "../diag/langsmith";
import type { TurnTrace } from "../diag/langsmith";
import { cloudChat } from "../llm/cloudLlm";
import { llmEngine } from "../llm/llmEngine";
import { getLlmProvider } from "../llm/provider";
import type { ChatMessage as LlmMessage, ChatToolCall } from "../llm/llmEngine";
import { CHAT_MODEL_SPEC } from "../llm/modelSetup";
import { getModelStatus } from "../llm/modelManager";
import { TOOL_SPECS } from "../llm/toolSpecs";
import { runToolCalls, toolContent, WRITE_TOOLS } from "../tools/executor";
import type { ToolCall } from "../tools/executor";
import { indexExchange, loadMemoryContext, maybeCompact, retrieveRag } from "./memory";
import {
  buildSystemPrompt,
  buildTurnMessage,
  buildUserContext,
  calendarSyncPrompt,
  CLAIM_NUDGE,
  claimsUnbackedAction,
  clockClarification,
  compactHistoryContent,
  CONFIRM_HINT,
  isAffirmation,
  MAX_TOOL_ROUNDS,
  recoverTextToolCall,
  sanitizeAnswer,
  parseAskUser,
  stepLabel,
} from "./pure";
import type { AgentChoice, AgentStep } from "./pure";

const N_CTX = 6144;
const MAX_REPLY_TOKENS = 400;

export class ModelNotReadyError extends Error {
  constructor() {
    super("El modelo del asistente aun no esta descargado.");
    this.name = "ModelNotReadyError";
  }
}

export interface AgentReply {
  response: string;
  device_commands: { command: string; payload: Record<string, unknown> }[];
  onboarding_done: boolean;
  /** Tap-able answers when the agent asked a clarifying question. */
  choices?: AgentChoice[];
}

export interface TurnOptions {
  message: string;
  onboarding?: boolean;
  /** YYYY-MM-DD: schedule the saved routine until this date (no interview). */
  calendarSyncUntil?: string;
  timezone?: string;
  location?: { lat: number; lng: number } | null;
  /** Streamed text of the final answer (not tool-call markup). */
  onPartial?: (text: string) => void;
  /** Live progress: called with the full list of steps every time one starts or finishes. */
  onStatus?: (steps: AgentStep[]) => void;
}

// One LLM context: turns, compaction and warmup run one at a time.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

let loading: Promise<void> | null = null;
async function ensureLoaded(): Promise<void> {
  if (llmEngine.isLoaded()) return;
  if (!loading) {
    const status = getModelStatus(CHAT_MODEL_SPEC);
    if (!status.downloaded) throw new ModelNotReadyError();
    const loadStart = Date.now();
    loading = llmEngine
      .load(status.uri, { nCtx: N_CTX, nBatch: 512, nGpuLayers: 0, stateCacheBudgetMb: 160 })
      .then(() => {
        logEvent("llm", `model loaded ms=${Date.now() - loadStart}`);
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

async function existingTitles(): Promise<string> {
  const now = new Date();
  const events = await eventsRepo.listEventsInWindow(
    now.toISOString(),
    new Date(now.getTime() + 14 * 86_400_000).toISOString(),
  );
  const titles = new Set(events.map((e) => e.summary.slice(0, 60).replace(/\n/g, " ")).filter(Boolean));
  return [...titles].sort().join("; ").slice(0, 600);
}

function looksLikeToolMarkup(text: string): boolean {
  return /tool_call|^\s*[\[{<]/.test(text);
}

async function runTurn(opts: TurnOptions): Promise<AgentReply> {
  // Opt-in LangSmith tracing (Settings): a no-op unless the user turned it on.
  const trace = startTurnTrace({ message: opts.message, provider: getLlmProvider(), onboarding: !!opts.onboarding });
  try {
    const reply = await runTurnInner(opts, trace);
    trace.finish(reply.response);
    return reply;
  } catch (e) {
    trace.fail(e);
    throw e;
  }
}

async function runTurnInner(opts: TurnOptions, trace: TurnTrace): Promise<AgentReply> {
  // A bare "a las 5" is am or pm: ask with two buttons, no model call needed (not during onboarding/routine modes).
  if (!opts.onboarding && !opts.calendarSyncUntil) {
    const clarify = clockClarification(opts.message);
    if (clarify) {
      await chatMessagesRepo.appendExchange(opts.message, clarify.question);
      logEvent("agent", "clock clarification asked (no llm call)");
      return { response: clarify.question, device_commands: [], onboarding_done: false, choices: clarify.choices };
    }
  }

  const steps: AgentStep[] = [];
  const emit = () => opts.onStatus?.(steps.map((st) => ({ ...st })));
  const begin = (label: string): number => {
    const id = steps.length + 1;
    steps.push({ id, label, state: "running" });
    emit();
    return id;
  };
  const finish = (id: number, ok = true) => {
    const st = steps.find((x) => x.id === id);
    if (st) {
      st.state = ok ? "done" : "failed";
      emit();
    }
  };

  // "cloud" = Gemini answers (tools still run on the phone); "local" = the on-device model.
  const cloud = getLlmProvider() === "cloud";
  const chat = (msgs: LlmMessage[], o: Parameters<typeof llmEngine.chat>[1]) =>
    cloud ? cloudChat(msgs, o) : llmEngine.chat(msgs, o);

  if (cloud || llmEngine.isLoaded()) {
    if (!cloud) await ensureLoaded();
  } else {
    const loadStep = begin("Despertando al asistente (la primera vez tarda)");
    await ensureLoaded();
    finish(loadStep);
  }
  const now = new Date();
  const timezone = opts.timezone || deviceTimezone();
  const [memory, settings, identity] = await Promise.all([
    loadMemoryContext(),
    settingsRepo.getSettings(),
    settingsRepo.getUserIdentity(),
  ]);
  const windowUserMessages = memory.history.filter((m) => m.role === "user").map((m) => m.content);
  const rag = await retrieveRag(opts.message, memory.params.rag_top_k, windowUserMessages);

  const calendarSync = opts.calendarSyncUntil
    ? calendarSyncPrompt(opts.calendarSyncUntil, await existingTitles())
    : "";
  const system = buildSystemPrompt({
    userContext: buildUserContext({
      now,
      timezone,
      fullName: identity.full_name,
      workStartHour: settings.work_start_hour,
      workEndHour: settings.work_end_hour,
      location: opts.location,
    }),
    routine: memory.routine,
    heuristics: memory.heuristics,
    summary: memory.summary,
    onboarding: !!opts.onboarding,
    calendarSync,
  });

  // Volatile hints ride on the user message (the system prefix stays cached).
  const notes: string[] = [];
  if (memory.recentActions) notes.push(memory.recentActions);
  const lastAssistant = [...memory.history].reverse().find((m) => m.role === "assistant");
  if (!opts.onboarding && isAffirmation(opts.message) && lastAssistant && lastAssistant.content.includes("?")) {
    notes.push(CONFIRM_HINT);
  }

  const messages: LlmMessage[] = [
    { role: "system", content: system },
    ...memory.history.map<LlmMessage>((m) => ({ role: m.role, content: compactHistoryContent(m.role, m.content) })),
    { role: "user", content: buildTurnMessage(now, opts.message, rag, memory.pending, notes) },
  ];

  const deviceCommands: AgentReply["device_commands"] = [];
  let untrustedSeen = false;
  let onboardingDone = false;
  let eventsCreated = false;
  let response = "";
  const turnStart = Date.now();
  const toolLog: string[] = [];
  let rounds = 0;
  let firstTtftMs = -1;
  let promptTokens = 0;
  let cachedTokens = 0;
  let decodeTps = 0;
  let writeToolSucceeded = false;
  let claimRetried = false;
  let choices: AgentChoice[] | undefined;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const withTools = round < MAX_TOOL_ROUNDS;
    const thinkStep = begin(round === 0 ? "Entendiendo tu mensaje" : "Preparando la respuesta");
    const llmStart = Date.now();
    const res = await chat(messages, {
      tools: withTools ? (isCycleEnabled() ? [...TOOL_SPECS, ...CYCLE_TOOL_SPECS] : TOOL_SPECS) : undefined,
      temperature: memory.params.llm_temperature,
      maxTokens: MAX_REPLY_TOKENS,
      onToken: opts.onPartial
        ? (_t, acc) => {
            {
              const clean = cleanModelText(acc);
              if (clean && !looksLikeToolMarkup(clean)) opts.onPartial?.(clean);
            }
          }
        : undefined,
    });

    finish(thinkStep);
    trace.llm(cloud, messages, res, llmStart, Date.now());
    rounds += 1;
    if (firstTtftMs < 0) firstTtftMs = res.metrics.ttftMs;
    promptTokens += res.metrics.promptTokens;
    cachedTokens += res.metrics.cachedTokens;
    decodeTps = res.metrics.decodeTokensPerSec || decodeTps;

    // The model printed its tool call as a ```json block instead of calling it: run it for real.
    if (withTools && res.toolCalls.length === 0) {
      const recovered = recoverTextToolCall(res.content);
      if (recovered) {
        logEvent("agent", `recovered text tool call: ${recovered.name}`, "warn");
        res.toolCalls = [
          { name: recovered.name, rawArguments: JSON.stringify(recovered.args), arguments: recovered.args, validJson: true },
        ];
        res.content = "";
      }
    }

    if (!withTools || res.toolCalls.length === 0) {
      response = sanitizeAnswer(res.content);
      // The small model sometimes says "agende tu cita" without calling anything: push back once.
      if (withTools && !claimRetried && claimsUnbackedAction(response, writeToolSucceeded)) {
        claimRetried = true;
        logEvent("agent", "unbacked claim detected, retrying once", "warn");
        messages.push({ role: "assistant", content: response });
        messages.push({ role: "user", content: CLAIM_NUDGE });
        response = "";
        continue;
      }
      break;
    }

    // The model is unsure: stop here and let the user tap an answer (the other calls are not executed).
    const askCall = res.toolCalls.find((c) => c.name === "ask_user" && c.validJson && c.arguments);
    const asked = askCall ? parseAskUser(askCall.arguments as Record<string, unknown>) : null;
    if (asked) {
      response = asked.question;
      choices = asked.choices.length ? asked.choices : undefined;
      toolLog.push(`ask_user:ok(${asked.choices.length} options)`);
      break;
    }

    const calls: ToolCall[] = res.toolCalls.map((c, i) => ({
      id: c.id || `call_${round}_${i}`,
      name: c.name,
      arguments: c.arguments ?? {},
      invalid: !c.validJson,
    }));
    const wireCalls: ChatToolCall[] = res.toolCalls.map((c, i) => ({
      id: calls[i].id as string,
      type: "function",
      function: { name: c.name, arguments: c.validJson ? c.rawArguments || "{}" : "{}" },
    }));
    messages.push({ role: "assistant", content: res.content, tool_calls: wireCalls });

    const toolSteps = calls.map((c) => begin(stepLabel(c.name)));
    const toolStart = Date.now();
    const outcome = await runToolCalls(calls, { untrustedSeen, timezone, userMessage: opts.message });
    toolSteps.forEach((id, i) => finish(id, !outcome.results[i].error));
    trace.tools(calls, outcome.results, toolStart, Date.now());
    untrustedSeen = outcome.untrustedSeen;
    onboardingDone ||= outcome.onboardingDone;
    eventsCreated ||= outcome.eventsCreated;
    deviceCommands.push(...outcome.deviceCommands);
    calls.forEach((c, i) => {
      const failure = outcome.results[i].error;
      if (!failure && WRITE_TOOLS.has(c.name)) writeToolSucceeded = true;
      toolLog.push(`${c.name}:${failure ? `err(${String(failure).slice(0, 70)})` : "ok"}`);
      messages.push({
        role: "tool",
        content: toolContent(c.name, outcome.results[i]),
        tool_call_id: c.id as string,
      });
    });
  }

  if (!response) response = deviceCommands.length || eventsCreated || onboardingDone ? "Listo." : "No pude responder esta vez. Intentalo de nuevo.";

  logEvent(
    "agent",
    `turn ok total=${Date.now() - turnStart}ms llm_calls=${rounds} ttft=${firstTtftMs}ms decode=${decodeTps.toFixed(1)}tps prompt_tok=${promptTokens} cached_tok=${cachedTokens} rag=${rag.length} tools=[${toolLog.join(",")}] reply_chars=${response.length}${opts.onboarding ? " onboarding" : ""}${opts.calendarSyncUntil ? " calsync" : ""}`,
  );
  await chatMessagesRepo.appendExchange(opts.message, response);
  if (eventsCreated && (opts.calendarSyncUntil || opts.onboarding)) {
    await profileRepo.setCalendarSync("done");
  }
  void afterTurn(opts.message, response, memory.params.short_term_memory_window, cloud);

  return { response, device_commands: deviceCommands, onboarding_done: onboardingDone, ...(choices ? { choices } : {}) };
}

/** Background upkeep: index the exchange for RAG and compact the memory when it piles up. */
function afterTurn(userMessage: string, response: string, window: number, cloud: boolean): Promise<void> {
  return exclusive(async () => {
    try {
      await indexExchange(userMessage, response);
    } catch {
      // RAG is optional
    }
    try {
      await maybeCompact(window, async (system, user) => {
        const r = await (cloud ? cloudChat : llmEngine.chat.bind(llmEngine))(
          [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          { maxTokens: 260, temperature: 0, cachePrompt: false },
        );
        return r.content;
      });
    } catch {
      // compaction retries on the next turn
    }
  });
}

export async function runAgentTurn(opts: TurnOptions): Promise<AgentReply> {
  try {
    return await exclusive(() => runTurn(opts));
  } catch (e) {
    if (e instanceof ModelNotReadyError) logEvent("agent", "model not ready", "warn");
    else logError("agent", "turn failed", e);
    throw e;
  }
}

/** Loads the model and primes the KV cache with the static prompt + tools so the first turn is fast. */
let warming: Promise<void> | null = null;
export function warmUpAgent(): Promise<void> {
  if (warming) return warming;
  warming = exclusive(async () => {
    try {
      if (getLlmProvider() === "cloud") return; // nothing to load: the cloud model needs no warm-up
      await ensureLoaded();
      const [settings, identity] = await Promise.all([settingsRepo.getSettings(), settingsRepo.getUserIdentity()]);
      const memory = await loadMemoryContext();
      const system = buildSystemPrompt({
        userContext: buildUserContext({
          now: new Date(),
          timezone: deviceTimezone(),
          fullName: identity.full_name,
          workStartHour: settings.work_start_hour,
          workEndHour: settings.work_end_hour,
          location: null,
        }),
        routine: memory.routine,
        heuristics: memory.heuristics,
        summary: memory.summary,
        onboarding: false,
        calendarSync: "",
      });
      await llmEngine.chat(
        [
          { role: "system", content: system },
          { role: "user", content: "hola" },
        ],
        { tools: TOOL_SPECS, maxTokens: 1, temperature: 0 },
      );
    } catch {
      // warmup is best-effort
    }
  }).finally(() => {
    warming = null;
  });
  return warming;
}

/** Frees the chat and embedding models (~1.4 GB of RAM). Queued behind any running turn so it never cuts one off.
 * The next turn (or warmUpAgent when the app returns to the foreground) loads the model again. */
export function releaseAgent(): Promise<void> {
  return exclusive(async () => {
    try {
      const wasLoaded = llmEngine.isLoaded();
      await llmEngine.unload();
      await releaseEmbedder();
      if (wasLoaded) logEvent("llm", "model released (app in background)");
    } catch (e) {
      logError("llm", "release failed", e);
    }
  });
}
