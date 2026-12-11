import { DatabaseSync } from "node:sqlite";

// op-sqlite passes/returns blobs as ArrayBuffer; node:sqlite wants Uint8Array.
const toParam = (v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
const fromRow = (row) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v]),
  );

const READ = /^\s*(SELECT|PRAGMA|WITH)\b/i;

export function open() {
  const db = new DatabaseSync(":memory:");
  const conn = {
    async execute(query, rawParams = []) {
      const params = rawParams.map(toParam);
      if (READ.test(query)) return { rows: db.prepare(query).all(...params).map(fromRow), rowsAffected: 0 };
      const body = query.trim().replace(/;$/, "");
      if (!params.length && body.includes(";")) {
        db.exec(query);
        return { rows: [], rowsAffected: 0 };
      }
      const r = db.prepare(query).run(...params);
      return { rows: [], rowsAffected: Number(r.changes) };
    },
    async transaction(fn) {
      db.exec("BEGIN");
      try {
        await fn(conn);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    async closeAsync() {
      db.close();
    },
  };
  return conn;
}
