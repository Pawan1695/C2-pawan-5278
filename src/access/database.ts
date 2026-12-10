import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

/** Opens the SQLite file that stores API keys and the audit log; tables are created on first use. */
export function openAccessDatabase(path: string): Database.Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 3000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_keys (
      key_id     TEXT PRIMARY KEY,
      key_hash   TEXT NOT NULL UNIQUE,
      team       TEXT NOT NULL,
      label      TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      ts      TEXT NOT NULL,
      key_id  TEXT NOT NULL,
      team    TEXT NOT NULL,
      tool    TEXT NOT NULL,
      query   TEXT NOT NULL,
      outcome TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_log_key_idx ON audit_log (key_id, id);
  `);
  return db;
}
