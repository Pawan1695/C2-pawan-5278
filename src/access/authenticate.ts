import type { Principal } from "../types.js";
import type { ApiKeyStore } from "./apiKeys.js";
import type { RateLimiter } from "./rateLimiter.js";

export type AuthDecision =
  | { ok: true; principal: Principal }
  | { ok: false; status: 401 | 429; detail: "Unauthorized" | "Too many requests" };

/**
 * The one gate used by the HTTP API and the MCP HTTP endpoint. It looks only at the `X-API-Key`
 * header value, so it can run before any request body is read.
 */
export function authenticate(
  keys: ApiKeyStore,
  limiter: RateLimiter,
  headerValue: string | string[] | undefined,
): AuthDecision {
  const rawKey = typeof headerValue === "string" ? headerValue : undefined;
  const principal = keys.verify(rawKey);
  if (!principal) return { ok: false, status: 401, detail: "Unauthorized" };
  if (!limiter.tryAcquire(principal.keyId)) return { ok: false, status: 429, detail: "Too many requests" };
  return { ok: true, principal };
}
