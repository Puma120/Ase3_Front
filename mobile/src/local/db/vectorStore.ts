import type { Scalar } from "@op-engineering/op-sqlite";

import { resolveExecutor } from "./db";
import { generateLocalId, nowIso, toNumber, toStringOrEmpty } from "./helpers";
import type {
  EmbeddingSource,
  SqlExecutor,
  VectorDocumentInput,
  VectorSearchHit,
  VectorSearchOptions,
  VectorStore,
} from "./types";

/**
 * Converts a JS number[] or Float32Array into a tightly sized ArrayBuffer
 * suitable for op-sqlite BLOB binding.
 */
export function vectorToBlob(vector: Float32Array | number[]): ArrayBuffer {
  const f32 = vector instanceof Float32Array ? vector : Float32Array.from(vector);
  const out = new ArrayBuffer(f32.byteLength);
  new Uint8Array(out).set(
    new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength),
  );
  return out;
}

/**
 * Converts a BLOB value returned by op-sqlite back into a Float32Array.
 */
export function blobToVector(raw: Scalar | undefined): Float32Array | null {
  if (!raw) {
    return null;
  }
  if (raw instanceof Float32Array) {
    return raw;
  }
  if (raw instanceof ArrayBuffer) {
    if (raw.byteLength % 4 !== 0) {
      return null;
    }
    return new Float32Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    if (raw.byteLength % 4 !== 0) {
      return null;
    }
    const copy = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    return new Float32Array(copy);
  }
  return null;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Initial VectorStore implementation backed by the `rag_embeddings` table
 * using Float32 BLOB storage and in-JS cosine similarity.
 *
 * Replacement point for sqlite-vec:
 * Once `"op-sqlite": { "sqliteVec": true }` is enabled in package.json and the
 * native APK is rebuilt, implement `SqliteVecVectorStore implements VectorStore`
 * against a `vec0` virtual table and return it from `createVectorStore()`.
 */
export class JsCosineVectorStore implements VectorStore {
  private readonly exec?: SqlExecutor;

  constructor(exec?: SqlExecutor) {
    this.exec = exec;
  }

  async upsert(doc: VectorDocumentInput): Promise<string> {
    const conn = await resolveExecutor(this.exec);
    const id = doc.id ?? generateLocalId("vec");
    const source: EmbeddingSource = doc.source ?? "chat";
    const createdAt = doc.createdAt ?? nowIso();
    const f32 =
      doc.vector instanceof Float32Array
        ? doc.vector
        : Float32Array.from(doc.vector);
    const blob = vectorToBlob(f32);

    await conn.execute(
      `INSERT INTO rag_embeddings (id, source, text, embedding, dims, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         source = excluded.source,
         text = excluded.text,
         embedding = excluded.embedding,
         dims = excluded.dims,
         created_at = excluded.created_at`,
      [id, source, doc.text, blob, f32.length, createdAt],
    );
    return id;
  }

  async search(
    queryVector: Float32Array | number[],
    options: VectorSearchOptions = {},
  ): Promise<VectorSearchHit[]> {
    const conn = await resolveExecutor(this.exec);
    const topK = options.topK ?? 5;
    const minScore = options.minScore ?? 0;
    const excludePrefixes = options.excludePrefixes ?? [];
    const query =
      queryVector instanceof Float32Array
        ? queryVector
        : Float32Array.from(queryVector);

    if (query.length === 0 || topK <= 0) {
      return [];
    }

    const sql = options.source
      ? "SELECT id, source, text, embedding, created_at FROM rag_embeddings WHERE dims = ? AND source = ?"
      : "SELECT id, source, text, embedding, created_at FROM rag_embeddings WHERE dims = ?";
    const params: Scalar[] = options.source
      ? [query.length, options.source]
      : [query.length];

    const res = await conn.execute(sql, params);
    const hits: VectorSearchHit[] = [];

    for (const row of res.rows) {
      const text = toStringOrEmpty(row.text);
      if (excludePrefixes.some((prefix) => text.startsWith(prefix))) {
        continue;
      }
      const vec = blobToVector(row.embedding);
      if (!vec) {
        continue;
      }
      const score = cosineSimilarity(query, vec);
      if (score < minScore) {
        continue;
      }
      hits.push({
        id: toStringOrEmpty(row.id),
        source: (toStringOrEmpty(row.source) || "chat") as EmbeddingSource,
        text,
        score,
        created_at: toStringOrEmpty(row.created_at),
      });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, topK);
  }

  async deleteById(id: string): Promise<void> {
    const conn = await resolveExecutor(this.exec);
    await conn.execute("DELETE FROM rag_embeddings WHERE id = ?", [id]);
  }

  async purgeOlderThan(cutoffIso: string): Promise<number> {
    const conn = await resolveExecutor(this.exec);
    const res = await conn.execute(
      "DELETE FROM rag_embeddings WHERE created_at < ?",
      [cutoffIso],
    );
    return res.rowsAffected;
  }

  async count(): Promise<number> {
    const conn = await resolveExecutor(this.exec);
    const res = await conn.execute(
      "SELECT COUNT(*) AS total FROM rag_embeddings",
    );
    return toNumber(res.rows[0]?.total, 0);
  }
}

/**
 * Factory for the active VectorStore implementation.
 * Swap to a sqlite-vec backed implementation here once sqliteVec is enabled.
 */
export function createVectorStore(exec?: SqlExecutor): VectorStore {
  return new JsCosineVectorStore(exec);
}
