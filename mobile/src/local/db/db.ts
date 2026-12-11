import { open, type DB, type Transaction } from "@op-engineering/op-sqlite";

import { resetFts5Cache, runMigrations } from "./migrations";
import type { SqlExecutor } from "./types";

export const DEFAULT_DB_NAME = "oportuno_local.db";

let dbInstance: DB | null = null;
let initPromise: Promise<DB> | null = null;

/**
 * Opens (once) and migrates the local SQLite database singleton.
 * Safe to call concurrently: all callers share the same initialization promise.
 */
export async function getDb(name = DEFAULT_DB_NAME): Promise<DB> {
  if (dbInstance) {
    return dbInstance;
  }
  if (!initPromise) {
    initPromise = (async () => {
      const db = open({ name });
      await db.execute("PRAGMA journal_mode = WAL;");
      await db.execute("PRAGMA foreign_keys = ON;");
      await runMigrations(db);
      dbInstance = db;
      return db;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

/**
 * Resolves either an explicit SqlExecutor (e.g. an active Transaction) or
 * the singleton DB connection.
 */
export async function resolveExecutor(exec?: SqlExecutor): Promise<SqlExecutor> {
  return exec ?? getDb();
}

/**
 * Runs a callback inside an op-sqlite transaction and returns its value.
 */
export async function runInTransaction<T>(
  fn: (tx: Transaction) => Promise<T>,
  db?: DB,
): Promise<T> {
  const conn = db ?? (await getDb());
  let result!: T;
  await conn.transaction(async (tx) => {
    result = await fn(tx);
  });
  return result;
}

/**
 * Closes the singleton DB connection and resets cached state.
 */
export async function closeDb(): Promise<void> {
  const current = dbInstance;
  dbInstance = null;
  initPromise = null;
  resetFts5Cache();
  if (current) {
    await current.closeAsync();
  }
}
