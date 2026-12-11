// On-device embeddings (EmbeddingGemma via llama.rn). Loaded on demand and released after
// a period of inactivity so it never competes with the chat model for RAM.

import { initLlama, type LlamaContext } from "llama.rn";

import { embedDocument, embedQuery } from "../agent/pure";
import { EMBEDDING_MODEL_SPEC, getModelStatus } from "./modelManager";

const IDLE_RELEASE_MS = 120_000;
const MAX_CHARS = 1800; // ~512 tokens

let ctx: LlamaContext | null = null;
let loading: Promise<LlamaContext> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

export function isEmbeddingModelAvailable(): boolean {
  try {
    return getModelStatus(EMBEDDING_MODEL_SPEC).downloaded;
  } catch {
    return false;
  }
}

async function getContext(): Promise<LlamaContext> {
  if (ctx) return ctx;
  if (!loading) {
    loading = (async () => {
      const status = getModelStatus(EMBEDDING_MODEL_SPEC);
      if (!status.downloaded) throw new Error("Embedding model not downloaded");
      const c = await initLlama({
        model: status.uri,
        embedding: true,
        pooling_type: "mean",
        n_ctx: 1024,
        n_batch: 1024,
        n_ubatch: 1024,
        n_gpu_layers: 0,
        use_mmap: true,
      });
      ctx = c;
      return c;
    })().finally(() => {
      loading = null;
    });
  }
  return loading;
}

function scheduleRelease(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    void releaseEmbedder();
  }, IDLE_RELEASE_MS);
}

export async function releaseEmbedder(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const current = ctx;
  ctx = null;
  if (current) await current.release();
}

/** L2-normalized embedding. Throws if the model is missing; callers treat RAG as optional. */
export async function embed(text: string, kind: "query" | "document"): Promise<Float32Array> {
  const c = await getContext();
  const clipped = text.slice(0, MAX_CHARS);
  const res = await c.embedding(kind === "query" ? embedQuery(clipped) : embedDocument(clipped), {
    embd_normalize: 2,
  });
  scheduleRelease();
  return Float32Array.from(res.embedding);
}
