import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { isTeam, type Principal, type Team } from "../types.js";

export const KEY_PREFIX = "gka_";
const MAX_KEY_LENGTH = 128;
const KEY_ID_LENGTH = 10;

export function hashKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export interface IssuedKey {
  /** Returned once at creation. Only the SHA-256 hash is stored. */
  rawKey: string;
  /** Hash prefix; safe to log and to pass to `--revoke`. */
  keyId: string;
  team: Team;
  expiresAt: string | null;
}

interface KeyRow {
  key_id: string;
  team: string;
  expires_at: string | null;
  revoked_at: string | null;
}

export class ApiKeyStore {
  constructor(
    private readonly db: Database.Database,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  issue(team: Team, options: { label?: string; days?: number } = {}): IssuedKey {
    if (!isTeam(team)) throw new Error(`Unknown team "${String(team)}"`);
    if (options.days !== undefined && !(options.days > 0)) throw new Error("days must be a positive number");

    const rawKey = `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    const keyHash = hashKey(rawKey);
    const keyId = keyHash.slice(0, KEY_ID_LENGTH);
    const now = this.clock();
    const expiresAt =
      options.days === undefined ? null : new Date(now.getTime() + options.days * 24 * 60 * 60 * 1000).toISOString();

    this.db
      .prepare(
        "INSERT INTO api_keys (key_id, key_hash, team, label, created_at, expires_at) VALUES (@keyId, @keyHash, @team, @label, @createdAt, @expiresAt)",
      )
      .run({ keyId, keyHash, team, label: options.label ?? null, createdAt: now.toISOString(), expiresAt });
    return { rawKey, keyId, team, expiresAt };
  }

  /** Returns true if a still-active key with this id was revoked. */
  revoke(keyId: string): boolean {
    const result = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE key_id = ? AND revoked_at IS NULL")
      .run(this.clock().toISOString(), keyId);
    return result.changes > 0;
  }

  /**
   * Maps a raw key to its principal. Missing, malformed, unknown, revoked and expired keys all
   * return null so the caller cannot tell them apart.
   */
  verify(rawKey: string | undefined | null): Principal | null {
    if (typeof rawKey !== "string") return null;
    if (!rawKey.startsWith(KEY_PREFIX) || rawKey.length > MAX_KEY_LENGTH) return null;

    const row = this.db
      .prepare("SELECT key_id, team, expires_at, revoked_at FROM api_keys WHERE key_hash = ?")
      .get(hashKey(rawKey)) as KeyRow | undefined;
    if (!row || row.revoked_at !== null) return null;
    if (row.expires_at !== null && Date.parse(row.expires_at) <= this.clock().getTime()) return null;
    if (!isTeam(row.team)) return null;
    return { keyId: row.key_id, team: row.team };
  }
}
