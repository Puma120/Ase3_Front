import type { DB } from "@op-engineering/op-sqlite";

import {
  CYCLE_SCHEMA_STATEMENTS,
  FTS5_SCHEMA_STATEMENTS,
  INITIAL_SCHEMA_STATEMENTS,
  SCHEMA_MIGRATIONS_TABLE_SQL,
} from "./schema";
import type { SqlExecutor } from "./types";

export interface Migration {
  version: number;
  name: string;
  up: (tx: SqlExecutor) => Promise<void>;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial_local_schema",
    up: async (tx) => {
      for (const sql of INITIAL_SCHEMA_STATEMENTS) {
        await tx.execute(sql);
      }
    },
  },
  {
    version: 2,
    name: "cycle_periods",
    up: async (tx) => {
      for (const sql of CYCLE_SCHEMA_STATEMENTS) {
        await tx.execute(sql);
      }
    },
  },
];

let fts5EnabledCache: boolean | null = null;

/**
 * Checks whether FTS5 is available in the current SQLite build and ensures
 * the FTS5 virtual tables exist. Returns false if the binary was built without
 * FTS5 support so callers can fall back to LIKE queries.
 */
export async function ensureFts5(db: DB): Promise<boolean> {
  if (fts5EnabledCache !== null) {
    return fts5EnabledCache;
  }
  try {
    for (const sql of FTS5_SCHEMA_STATEMENTS) {
      await db.execute(sql);
    }
    fts5EnabledCache = true;
    return true;
  } catch {
    fts5EnabledCache = false;
    return false;
  }
}

export function isFts5Enabled(): boolean {
  return fts5EnabledCache === true;
}

export function resetFts5Cache(): void {
  fts5EnabledCache = null;
}

/**
 * Runs all pending versioned migrations inside individual transactions and
 * records them in `schema_migrations`.
 */
export async function runMigrations(db: DB): Promise<number[]> {
  await db.execute(SCHEMA_MIGRATIONS_TABLE_SQL);
  const res = await db.execute(
    "SELECT version FROM schema_migrations ORDER BY version ASC",
  );
  const applied = new Set<number>(
    res.rows.map((row) => Number(row.version)),
  );

  const newlyApplied: number[] = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }
    await db.transaction(async (tx) => {
      await migration.up(tx);
      await tx.execute(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        [migration.version, migration.name, new Date().toISOString()],
      );
    });
    newlyApplied.push(migration.version);
  }

  // FTS5 setup is run outside the core migration so a build without FTS5
  // still completes v1 cleanly and falls back to LIKE search.
  await ensureFts5(db);

  return newlyApplied;
}
