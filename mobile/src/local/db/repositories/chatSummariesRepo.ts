import { resolveExecutor } from "../db";
import { nowIso, toNullableString, toStringOrEmpty } from "../helpers";
import type { ChatSummary, SqlExecutor } from "../types";

export async function getChatSummary(
  exec?: SqlExecutor,
): Promise<ChatSummary | null> {
  const conn = await resolveExecutor(exec);
  const res = await conn.execute(
    "SELECT summary, summarized_until, updated_at FROM chat_summaries WHERE id = 1",
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return {
    summary: toStringOrEmpty(row.summary),
    summarized_until: toNullableString(row.summarized_until),
    updated_at: toStringOrEmpty(row.updated_at),
  };
}

export async function upsertChatSummary(
  summary: string,
  summarizedUntil: string | null,
  updatedAt?: string,
  exec?: SqlExecutor,
): Promise<ChatSummary> {
  const conn = await resolveExecutor(exec);
  const ts = updatedAt ?? nowIso();
  await conn.execute(
    `INSERT INTO chat_summaries (id, summary, summarized_until, updated_at)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       summary = excluded.summary,
       summarized_until = excluded.summarized_until,
       updated_at = excluded.updated_at`,
    [summary, summarizedUntil, ts],
  );
  return {
    summary,
    summarized_until: summarizedUntil,
    updated_at: ts,
  };
}

export async function clearChatSummary(exec?: SqlExecutor): Promise<void> {
  const conn = await resolveExecutor(exec);
  await conn.execute("DELETE FROM chat_summaries WHERE id = 1");
}
