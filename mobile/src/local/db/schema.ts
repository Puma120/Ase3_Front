/**
 * Core SQLite DDL statements for the local single-user database.
 * Unifies Postgres (user_settings) and MongoDB collections (user_profile,
 * scheduled_tasks, activity_logs, reminders, chat_history, chat_summaries,
 * agent_state, agent_params, user_state, notifications) plus local events
 * and RAG embeddings.
 */

export const SCHEMA_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

export const CYCLE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cycle_periods (
    start_date TEXT PRIMARY KEY,
    length_days INTEGER,
    created_at TEXT NOT NULL
  );`,
];

export const INITIAL_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS user_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT,
    full_name TEXT,
    timezone TEXT NOT NULL DEFAULT 'America/Mexico_City',
    work_start_hour INTEGER NOT NULL DEFAULT 9,
    work_end_hour INTEGER NOT NULL DEFAULT 18,
    proactive_suggestions_enabled INTEGER NOT NULL DEFAULT 1,
    focus_mode_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_start_hour INTEGER NOT NULL DEFAULT 22,
    quiet_end_hour INTEGER NOT NULL DEFAULT 8,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS user_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    onboarding TEXT NOT NULL DEFAULT 'pending',
    calendar_sync TEXT,
    schedule_timezone TEXT,
    wake_weekday TEXT,
    sleep_weekday TEXT,
    wake_weekend TEXT,
    sleep_weekend TEXT,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS profile_facts (
    key TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    until TEXT,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS scheduled_tasks (
    task_id TEXT PRIMARY KEY,
    event_id TEXT,
    parent_task_id TEXT,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    due_at TEXT,
    focus INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_status_end
    ON scheduled_tasks (status, end_at);`,

  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    google_event_id TEXT,
    summary TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    recurrence_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_events_window
    ON events (start_at, end_at);`,

  `CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    fire_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    local_notification_id TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_reminders_status_fire
    ON reminders (status, fire_at);`,

  `CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_kind_created
    ON activity_logs (kind, created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_created
    ON chat_messages (created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS chat_summaries (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    summary TEXT NOT NULL DEFAULT '',
    summarized_until TEXT,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS agent_pending_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tool TEXT NOT NULL,
    arguments_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_agent_pending_expires
    ON agent_pending_actions (expires_at);`,

  `CREATE TABLE IF NOT EXISTS agent_params (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    short_term_memory_window INTEGER NOT NULL DEFAULT 10,
    rag_top_k INTEGER NOT NULL DEFAULT 5,
    llm_temperature REAL NOT NULL DEFAULT 0.3,
    updated_at TEXT NOT NULL
  );`,

  `CREATE TABLE IF NOT EXISTS user_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_seen TEXT,
    focus_on INTEGER NOT NULL DEFAULT 0,
    location_lat REAL,
    location_lng REAL,
    location_accuracy REAL,
    location_updated_at TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    dedupe_key TEXT NOT NULL UNIQUE,
    read INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_created
    ON notifications (created_at DESC);`,

  `CREATE TABLE IF NOT EXISTS rag_embeddings (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'chat',
    text TEXT NOT NULL,
    embedding BLOB NOT NULL,
    dims INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_rag_embeddings_created
    ON rag_embeddings (created_at DESC);`,
];

/**
 * Optional FTS5 virtual tables and sync triggers for fast full-text search
 * over chat messages and profile facts.
 * Requires `"op-sqlite": { "fts5": true }` in package.json; if the native build
 * was compiled without FTS5, migration skips these statements cleanly and
 * repositories fall back to LIKE queries.
 */
export const FTS5_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts
    USING fts5(content, content='chat_messages', content_rowid='id');`,
  `CREATE TRIGGER IF NOT EXISTS trg_chat_messages_ai
    AFTER INSERT ON chat_messages BEGIN
      INSERT INTO chat_messages_fts(rowid, content) VALUES (new.id, new.content);
    END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_chat_messages_ad
    AFTER DELETE ON chat_messages BEGIN
      INSERT INTO chat_messages_fts(chat_messages_fts, rowid, content)
      VALUES ('delete', old.id, old.content);
    END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_chat_messages_au
    AFTER UPDATE ON chat_messages BEGIN
      INSERT INTO chat_messages_fts(chat_messages_fts, rowid, content)
      VALUES ('delete', old.id, old.content);
      INSERT INTO chat_messages_fts(rowid, content) VALUES (new.id, new.content);
    END;`,

  `CREATE VIRTUAL TABLE IF NOT EXISTS profile_facts_fts
    USING fts5(fact_key UNINDEXED, text);`,
  `CREATE TRIGGER IF NOT EXISTS trg_profile_facts_ai
    AFTER INSERT ON profile_facts BEGIN
      INSERT INTO profile_facts_fts(fact_key, text) VALUES (new.key, new.text);
    END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_profile_facts_ad
    AFTER DELETE ON profile_facts BEGIN
      DELETE FROM profile_facts_fts WHERE fact_key = old.key;
    END;`,
  `CREATE TRIGGER IF NOT EXISTS trg_profile_facts_au
    AFTER UPDATE ON profile_facts BEGIN
      DELETE FROM profile_facts_fts WHERE fact_key = old.key;
      INSERT INTO profile_facts_fts(fact_key, text) VALUES (new.key, new.text);
    END;`,
];
