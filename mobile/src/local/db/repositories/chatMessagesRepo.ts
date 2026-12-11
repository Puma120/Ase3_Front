import { resolveExecutor, runInTransaction } from "../db";
import { buildFts5Query, nowIso, toNumber, toStringOrEmpty } from "../helpers";
import { isFts5Enabled } from "../migrations";
import type { ChatMessage, ChatRole, SqlExecutor } from "../types";

function mapMessageRow(row: Record<string, unknown>): ChatMessage {
  const rawRole = toStringOrEmpty(row.role as string | undefined);
  const role: ChatRole = rawRole === "assistant" ? "assistant" : "user";
  return {
    id: toNumber(row.id as number | undefined, 0),
    role,
    content: toStringOrEmpty(row.content as string | undefined),
    created_at: toStringOrEmpty(row.created_at as string | undefined),
  };
}

export async function appendMessage(
  role: ChatRole,
  content: string,
  createdAt?: string,
  exec?: SqlExecutor,
): Promise<ChatMessage> {
  const conn = await resolveExecutor(exec);
  const ts = createdAt ?? nowIso();
  const res = await conn.execute(
    "INSERT INTO chat_messages (role, content, created_at) VALUES (?, ?, ?)",
    [role, content, ts],
  );
  return {
    id: res.insertId ?? 0,
    role,
    content,
    created_at: ts,
  };
}

/**
 * Inserts a user + assistant turn atomically with monotonic timestamps.
 */
export async function appendExchange(
  userMessage: string,
  assistantMessage: string,
  exec?: SqlExecutor,
): Promise<[ChatMessage, ChatMessage]> {
  const userDate = new Date();
  const assistantDate = new Date(userDate.getTime() + 1);

  if (exec) {
    const u = await appendMessage("user", userMessage, userDate.toISOString(), exec);
    const a = await appendMessage(
      "assistant",
      assistantMessage,
      assistantDate.toISOString(),
      exec,
    );
    return [u, a];
  }

  return runInTransaction(async (tx) => {
    const u = await appendMessage("user", userMessage, userDate.toISOString(), tx);
    const a = await appendMessage(
      "assistant",
      assistantMessage,
      assistantDate.toISOString(),
      tx,
    );
    return [u, a];
  });
}

/**
 * Returns the latest `limit` messages ordered chronologically (oldest first).
 */
export async function getRecentMessages(
  limit = 30,
  exec?: SqlExecutor,
): Promise<ChatMessage[]> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    `SELECT id, role, content, created_at
     FROM chat_messages
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [limit],
  );
  return res.rows.map(mapMessageRow).reverse();
}

/**
 * Returns messages strictly newer than `afterIso` ordered chronologically
 * (used by summary compaction).
 */
export async function getMessagesAfter(
  afterIso: string | null,
  exec?: SqlExecutor,
): Promise<ChatMessage[]> {
  const conn = await resolveExecutor(exec);
  const res = afterIso
    ? await conn.execute(
        `SELECT id, role, content, created_at
         FROM chat_messages
         WHERE created_at > ?
         ORDER BY created_at ASC, id ASC`,
        [afterIso],
      )
    : await conn.execute(
        `SELECT id, role, content, created_at
         FROM chat_messages
         ORDER BY created_at ASC, id ASC`,
      );
  return res.rows.map(mapMessageRow);
}

/**
 * Full-text search over chat messages using FTS5 when available,
 * falling back to case-insensitive LIKE search otherwise.
 */
export async function searchMessages(
  query: string,
  limit = 15,
  exec?: SqlExecutor,
): Promise<ChatMessage[]> {
  const conn = await resolveExecutor(exec);
  const trimmed = query.trim();
  if (!trimmed || limit <= 0) {
    return [];
  }

  if (isFts5Enabled()) {
    const ftsQuery = buildFts5Query(trimmed);
    if (ftsQuery) {
      try {
        const res = await conn.execute(
          `SELECT cm.id, cm.role, cm.content, cm.created_at
           FROM chat_messages_fts fts
           JOIN chat_messages cm ON cm.id = fts.rowid
           WHERE chat_messages_fts MATCH ?
           ORDER BY bm25(chat_messages_fts)
           LIMIT ?`,
          [ftsQuery, limit],
        );
        return res.rows.map(mapMessageRow);
      } catch {
        // Fall through to LIKE fallback.
      }
    }
  }

  const pattern = `%${trimmed.toLowerCase()}%`;
  const res = await conn.execute(
    `SELECT id, role, content, created_at
     FROM chat_messages
     WHERE LOWER(content) LIKE ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [pattern, limit],
  );
  return res.rows.map(mapMessageRow);
}

/**
 * Deletes messages older than `retentionDays` (default 30, matching backend TTL).
 */
export async function purgeOldMessages(
  retentionDays = 30,
  exec?: SqlExecutor,
): Promise<number> {
  const conn = await resolveExecutor(exec);
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const res = await conn.execute(
    "DELETE FROM chat_messages WHERE created_at < ?",
    [cutoff],
  );
  return res.rowsAffected;
}
