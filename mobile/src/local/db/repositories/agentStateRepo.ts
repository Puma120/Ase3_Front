import { resolveExecutor } from "../db";
import {
  nowIso,
  safeJsonParse,
  toBool,
  toIntBool,
  toNullableString,
  toNumber,
  toStringOrEmpty,
} from "../helpers";
import type {
  AgentParams,
  AgentParamsPatch,
  AgentPendingAction,
  SqlExecutor,
  UserLocation,
  UserState,
} from "../types";

export const PENDING_ACTION_TTL_HOURS = 24;
export const MAX_PENDING_ACTIONS = 10;

export const DEFAULT_AGENT_PARAMS: AgentParams = {
  short_term_memory_window: 10,
  rag_top_k: 5,
  llm_temperature: 0.3,
};

function mapPendingRow(row: Record<string, unknown>): AgentPendingAction {
  return {
    id: toNumber(row.id as number | undefined, 0),
    tool: toStringOrEmpty(row.tool as string | undefined),
    arguments: safeJsonParse<Record<string, unknown>>(
      row.arguments_json as string | undefined,
      {},
    ),
    created_at: toStringOrEmpty(row.created_at as string | undefined),
    expires_at: toStringOrEmpty(row.expires_at as string | undefined),
  };
}

export async function purgeExpiredPendingActions(
  nowIsoStr?: string,
  exec?: SqlExecutor,
): Promise<number> {
  const conn = await resolveExecutor(exec);
  const cutoff = nowIsoStr ?? nowIso();
  const res = await conn.execute(
    "DELETE FROM agent_pending_actions WHERE expires_at <= ?",
    [cutoff],
  );
  return res.rowsAffected;
}

/**
 * Records a blocked tool action awaiting explicit user confirmation.
 * Retains at most MAX_PENDING_ACTIONS most recent entries (matching workflow.py).
 */
export async function addPendingAction(
  tool: string,
  args: Record<string, unknown>,
  exec?: SqlExecutor,
): Promise<AgentPendingAction> {
  const conn = await resolveExecutor(exec);
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(
    now.getTime() + PENDING_ACTION_TTL_HOURS * 3_600_000,
  ).toISOString();

  await purgeExpiredPendingActions(createdAt, conn);

  const res = await conn.execute(
    `INSERT INTO agent_pending_actions (tool, arguments_json, created_at, expires_at)
     VALUES (?, ?, ?, ?)`,
    [tool, JSON.stringify(args), createdAt, expiresAt],
  );

  // Trim oldest rows if over MAX_PENDING_ACTIONS.
  await conn.execute(
    `DELETE FROM agent_pending_actions
     WHERE id NOT IN (
       SELECT id FROM agent_pending_actions
       ORDER BY id DESC
       LIMIT ?
     )`,
    [MAX_PENDING_ACTIONS],
  );

  return {
    id: res.insertId ?? 0,
    tool,
    arguments: args,
    created_at: createdAt,
    expires_at: expiresAt,
  };
}

export async function getPendingActions(
  exec?: SqlExecutor,
): Promise<AgentPendingAction[]> {
  const conn = await resolveExecutor(exec);
  const now = nowIso();
  await purgeExpiredPendingActions(now, conn);
  const res = await conn.execute(
    `SELECT id, tool, arguments_json, created_at, expires_at
     FROM agent_pending_actions
     WHERE expires_at > ?
     ORDER BY id ASC`,
    [now],
  );
  return res.rows.map(mapPendingRow);
}

export async function clearPendingActions(
  tools?: string[],
  exec?: SqlExecutor,
): Promise<number> {
  const conn = await resolveExecutor(exec);
  if (!tools) {
    const res = await conn.execute("DELETE FROM agent_pending_actions");
    return res.rowsAffected;
  }
  if (tools.length === 0) {
    return 0;
  }
  const placeholders = tools.map(() => "?").join(", ");
  const res = await conn.execute(
    `DELETE FROM agent_pending_actions WHERE tool IN (${placeholders})`,
    tools,
  );
  return res.rowsAffected;
}

async function ensureAgentParamsRow(conn: SqlExecutor): Promise<void> {
  await conn.execute(
    `INSERT OR IGNORE INTO agent_params (
      id, short_term_memory_window, rag_top_k, llm_temperature, updated_at
    ) VALUES (1, ?, ?, ?, ?)`,
    [
      DEFAULT_AGENT_PARAMS.short_term_memory_window,
      DEFAULT_AGENT_PARAMS.rag_top_k,
      DEFAULT_AGENT_PARAMS.llm_temperature,
      nowIso(),
    ],
  );
}

export async function getAgentParams(exec?: SqlExecutor): Promise<AgentParams> {
  const conn = await resolveExecutor(exec);
  await ensureAgentParamsRow(conn);
  const res = await conn.execute(
    "SELECT short_term_memory_window, rag_top_k, llm_temperature FROM agent_params WHERE id = 1",
  );
  const row = res.rows[0];
  if (!row) {
    return { ...DEFAULT_AGENT_PARAMS };
  }
  return {
    short_term_memory_window: toNumber(
      row.short_term_memory_window,
      DEFAULT_AGENT_PARAMS.short_term_memory_window,
    ),
    rag_top_k: toNumber(row.rag_top_k, DEFAULT_AGENT_PARAMS.rag_top_k),
    llm_temperature: toNumber(
      row.llm_temperature,
      DEFAULT_AGENT_PARAMS.llm_temperature,
    ),
  };
}

export async function updateAgentParams(
  patch: AgentParamsPatch,
  exec?: SqlExecutor,
): Promise<AgentParams> {
  const conn = await resolveExecutor(exec);
  const current = await getAgentParams(conn);
  const next: AgentParams = {
    short_term_memory_window:
      patch.short_term_memory_window ?? current.short_term_memory_window,
    rag_top_k: patch.rag_top_k ?? current.rag_top_k,
    llm_temperature: patch.llm_temperature ?? current.llm_temperature,
  };
  await conn.execute(
    `UPDATE agent_params SET
      short_term_memory_window = ?,
      rag_top_k = ?,
      llm_temperature = ?,
      updated_at = ?
     WHERE id = 1`,
    [
      next.short_term_memory_window,
      next.rag_top_k,
      next.llm_temperature,
      nowIso(),
    ],
  );
  return next;
}

async function ensureUserStateRow(conn: SqlExecutor): Promise<void> {
  await conn.execute(
    "INSERT OR IGNORE INTO user_state (id, focus_on) VALUES (1, 0)",
  );
}

export async function getUserState(exec?: SqlExecutor): Promise<UserState> {
  const conn = await resolveExecutor(exec);
  await ensureUserStateRow(conn);
  const res = await conn.execute(
    `SELECT last_seen, focus_on, location_lat, location_lng, location_accuracy, location_updated_at
     FROM user_state WHERE id = 1`,
  );
  const row = res.rows[0];
  if (!row) {
    return { last_seen: null, focus_on: false, location: null };
  }
  const hasLocation =
    typeof row.location_lat === "number" &&
    typeof row.location_lng === "number" &&
    typeof row.location_updated_at === "string";
  const location: UserLocation | null = hasLocation
    ? {
        lat: row.location_lat as number,
        lng: row.location_lng as number,
        accuracy:
          typeof row.location_accuracy === "number" ? row.location_accuracy : null,
        updated_at: row.location_updated_at as string,
      }
    : null;

  return {
    last_seen: toNullableString(row.last_seen),
    focus_on: toBool(row.focus_on),
    location,
  };
}

export async function touchUserState(exec?: SqlExecutor): Promise<void> {
  const conn = await resolveExecutor(exec);
  await ensureUserStateRow(conn);
  await conn.execute("UPDATE user_state SET last_seen = ? WHERE id = 1", [
    nowIso(),
  ]);
}

export async function updateLocation(
  lat: number,
  lng: number,
  accuracy?: number | null,
  exec?: SqlExecutor,
): Promise<void> {
  const conn = await resolveExecutor(exec);
  await ensureUserStateRow(conn);
  const ts = nowIso();
  await conn.execute(
    `UPDATE user_state SET
      last_seen = ?,
      location_lat = ?,
      location_lng = ?,
      location_accuracy = ?,
      location_updated_at = ?
     WHERE id = 1`,
    [ts, lat, lng, accuracy ?? null, ts],
  );
}

export async function setFocusOn(
  focusOn: boolean,
  exec?: SqlExecutor,
): Promise<void> {
  const conn = await resolveExecutor(exec);
  await ensureUserStateRow(conn);
  await conn.execute("UPDATE user_state SET focus_on = ? WHERE id = 1", [
    toIntBool(focusOn),
  ]);
}
