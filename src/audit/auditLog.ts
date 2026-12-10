import type Database from "better-sqlite3";
import type { Principal } from "../types.js";

export const MAX_AUDIT_QUERY_LENGTH = 500;

export interface AuditRow {
  id: number;
  ts: string;
  key_id: string;
  team: string;
  tool: string;
  query: string;
  outcome: string;
}

/**
 * Who asked what, and how it ended. Stores the key id (a hash prefix), the team, the tool, the
 * query text (capped) and an outcome label. Never the raw key and never document text.
 */
export class AuditLog {
  constructor(
    private readonly db: Database.Database,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  record(principal: Principal, tool: string, query: string, outcome: string): void {
    this.db
      .prepare("INSERT INTO audit_log (ts, key_id, team, tool, query, outcome) VALUES (?, ?, ?, ?, ?, ?)")
      .run(
        this.clock().toISOString(),
        principal.keyId,
        principal.team,
        tool,
        query.slice(0, MAX_AUDIT_QUERY_LENGTH),
        outcome,
      );
  }

  recent(limit = 50): AuditRow[] {
    return this.db
      .prepare("SELECT id, ts, key_id, team, tool, query, outcome FROM audit_log ORDER BY id DESC LIMIT ?")
      .all(limit) as AuditRow[];
  }
}
