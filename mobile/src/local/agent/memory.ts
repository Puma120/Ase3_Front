// Layered memory of the local agent over SQLite: short window, rolling summary,
// profile/routine, learned heuristics, pending actions and semantic recall (RAG).

import {
  activityLogsRepo,
  agentStateRepo,
  chatMessagesRepo,
  chatSummariesRepo,
  createVectorStore,
  profileRepo,
} from "../db";
import type { ChatMessage } from "../db";
import { embed, isEmbeddingModelAvailable } from "../llm/embedder";
import {
  buildSummaryInput,
  deriveHeuristics,
  formatFacts,
  formatRecentActions,
  formatPending,
  isWorthIndexing,
  selectForCompaction,
  SUMMARY_PROMPT,
} from "./pure";

const RAG_MIN_SCORE = 0.5;

export interface MemoryContext {
  params: { short_term_memory_window: number; rag_top_k: number; llm_temperature: number };
  history: ChatMessage[];
  summary: string;
  routine: string;
  pending: string;
  heuristics: string;
  /** What the agent did in the last hours (tool results are not stored in the chat history). */
  recentActions: string;
}

/** The model only replays the last 5 chat messages (fixed; the stored short_term_memory_window is ignored).
 * Older context comes from the rolling summary, the recent-actions note and RAG. */
export const HISTORY_MESSAGES = 7;

async function optional<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

export async function loadMemoryContext(): Promise<MemoryContext> {
  const stored = await agentStateRepo.getAgentParams();
  const params = { ...stored, short_term_memory_window: HISTORY_MESSAGES };
  const [rawHistory, summary, facts, schedule, pending, logs] = await Promise.all([
    chatMessagesRepo.getRecentMessages(params.short_term_memory_window),
    optional(chatSummariesRepo.getChatSummary(), null),
    optional(profileRepo.getFacts(), {}),
    optional(profileRepo.getSchedule(), {}),
    optional(agentStateRepo.getPendingActions(), []),
    optional(activityLogsRepo.listRecentActivityLogs(500), []),
  ]);
  const history = [...rawHistory];
  while (history.length && history[0].role === "assistant") history.shift();

  return {
    params,
    history,
    summary: summary?.summary ?? "",
    routine: formatFacts(Object.values(facts), schedule),
    pending: formatPending(pending.map((p) => ({ tool: p.tool, arguments: p.arguments }))),
    heuristics: deriveHeuristics(logs),
    recentActions: formatRecentActions(logs),
  };
}

/** Semantic recall of past exchanges; empty when the embedding model is missing or fails. */
export async function retrieveRag(query: string, topK: number, windowUserMessages: string[]): Promise<string[]> {
  if (!isEmbeddingModelAvailable()) return [];
  try {
    const vector = await embed(query, "query");
    const hits = await createVectorStore().search(vector, {
      topK,
      minScore: RAG_MIN_SCORE,
      source: "chat",
      excludePrefixes: windowUserMessages.map((m) => `Usuario: ${m}\n`),
    });
    return hits.map((h) => h.text);
  } catch {
    return [];
  }
}

export async function indexExchange(userMessage: string, response: string): Promise<void> {
  if (!isEmbeddingModelAvailable() || !isWorthIndexing(userMessage, response)) return;
  const text = `Usuario: ${userMessage}\nAsistente: ${response}`;
  const vector = await embed(text, "document");
  await createVectorStore().upsert({ text, vector, source: "chat" });
}

/** Folds old messages into the rolling summary once enough pile up. `summarize` is the LLM call. */
export async function maybeCompact(
  window: number,
  summarize: (system: string, user: string) => Promise<string>,
): Promise<boolean> {
  const current = await chatSummariesRepo.getChatSummary();
  const unsummarized = await chatMessagesRepo.getMessagesAfter(current?.summarized_until ?? null);
  const old = selectForCompaction(unsummarized, window);
  if (!old) return false;
  const text = (await summarize(SUMMARY_PROMPT, buildSummaryInput(current?.summary ?? "", old))).trim();
  if (!text) return false;
  await chatSummariesRepo.upsertChatSummary(text, old[old.length - 1].created_at);
  return true;
}
