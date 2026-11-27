/**
 * Cache decision of the Context_API (design "Cache rules", 8.1 to 8.5, 8.7). Pure, no AWS calls.
 * The Lambda decides freshness from `fetchedAt`; it never trusts the table TTL, which can lag.
 */

export const OPEN_TTL_MS = 30_000;
export const CLOSED_TTL_MS = 7 * 24 * 60 * 60_000;
/** CloudTrail can lag several minutes; a reply fetched sooner after the close is not frozen (8.3, 8.7). */
export const CLOSE_MARGIN_MS = 15 * 60_000;
/** One refresh bypass per incident per this long (8.4). */
export const REFRESH_INTERVAL_MS = 30_000;

export interface StoredContext {
  /** Epoch ms when the stored reply was built (8.1, 8.5). */
  readonly fetchedAtMs: number;
}

export interface CacheInput {
  /** The stored reply, or undefined when none exists. */
  readonly stored: StoredContext | undefined;
  /** Epoch ms of the `closed` event's `sourceOccurredAt`; undefined while the incident is open. */
  readonly closedAtMs: number | undefined;
  readonly nowMs: number;
  /** The request asked to refresh. */
  readonly refresh: boolean;
}

export type CacheDecision = { readonly action: "serve" } | { readonly action: "build" };

/** How long a reply fetched at `fetchedAtMs` stays fresh (8.2, 8.3, 8.7). */
export function freshForMs(fetchedAtMs: number, closedAtMs: number | undefined): number {
  if (closedAtMs === undefined) return OPEN_TTL_MS;
  return fetchedAtMs - closedAtMs >= CLOSE_MARGIN_MS ? CLOSED_TTL_MS : OPEN_TTL_MS;
}

/**
 * Serve the stored reply or build a new one. A refresh request bypasses a stored reply only when
 * it is at least 30 s old, so there is at most one bypass per 30 s without extra state (8.4).
 * A stored time in the future (clock skew) counts as age 0.
 */
export function decideCache(input: CacheInput): CacheDecision {
  const { stored, closedAtMs, nowMs, refresh } = input;
  if (!stored) return { action: "build" };
  const ageMs = Math.max(0, nowMs - stored.fetchedAtMs);
  if (ageMs >= freshForMs(stored.fetchedAtMs, closedAtMs)) return { action: "build" };
  if (refresh && ageMs >= REFRESH_INTERVAL_MS) return { action: "build" };
  return { action: "serve" };
}

/** Table TTL (epoch seconds) for a stored reply; a hint only, freshness is decided by `decideCache`. */
export function expiresAtSeconds(fetchedAtMs: number, closedAtMs: number | undefined): number {
  return Math.ceil((fetchedAtMs + freshForMs(fetchedAtMs, closedAtMs)) / 1000);
}
