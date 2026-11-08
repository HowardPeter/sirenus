import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

export type FaultMode = "db-timeout" | "error" | "latency";

export interface FaultFlag {
  mode: FaultMode;
  rate: number; // 0..1
  latencyMs?: number; // for "latency" mode
  until: string; // ISO-8601 expiry
}

const CACHE_TTL_MS = 5000;
const FAULT_MODES: readonly string[] = ["db-timeout", "error", "latency"];

let ssm: SSMClient | undefined;

// Module-level cache. `flag === null` is the "no flag" sentinel.
let cache: { flag: FaultFlag | null; readAt: number } | undefined;

function isExpired(flag: FaultFlag, now: number): boolean {
  const until = Date.parse(flag.until);
  return Number.isNaN(until) || now >= until;
}

/** Parse and validate the SSM value. Returns null for anything invalid. */
function parseFlag(raw: string | undefined): FaultFlag | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;

  if (typeof v.mode !== "string" || !FAULT_MODES.includes(v.mode)) return null;
  if (typeof v.rate !== "number" || !(v.rate >= 0 && v.rate <= 1)) return null;
  if (typeof v.until !== "string" || Number.isNaN(Date.parse(v.until))) return null;
  if (
    v.latencyMs !== undefined &&
    (typeof v.latencyMs !== "number" || !Number.isFinite(v.latencyMs) || v.latencyMs < 0)
  ) {
    return null;
  }

  const flag: FaultFlag = { mode: v.mode as FaultMode, rate: v.rate, until: v.until };
  if (v.latencyMs !== undefined) flag.latencyMs = v.latencyMs;
  return flag;
}

async function readFlag(): Promise<FaultFlag | null> {
  const name = process.env.FAULT_FLAG_PARAM;
  if (!name) return null;
  ssm ??= new SSMClient({});
  try {
    const res = await ssm.send(new GetParameterCommand({ Name: name }));
    return parseFlag(res.Parameter?.Value);
  } catch (err) {
    // Fail open: cache the sentinel (done by caller) so we don't retry per request.
    const message = err instanceof Error ? err.message : String(err);
    console.log(
      JSON.stringify({ level: "warn", message: "fault flag SSM read failed; assuming no flag", error: message }),
    );
    return null;
  }
}

/**
 * Returns the current fault flag, or null when missing, invalid, expired, or unreadable.
 * Cached in memory for 5 s; SSM is re-read only after the cache expires.
 */
export async function getFaultFlag(): Promise<FaultFlag | null> {
  const now = Date.now();
  if (!cache || now - cache.readAt >= CACHE_TTL_MS) {
    cache = { flag: await readFlag(), readAt: now };
  }
  const { flag } = cache;
  return flag && !isExpired(flag, now) ? flag : null;
}

/**
 * Pure decision. `draw` is a random number in [0,1).
 * faulted is true only for a valid, non-expired flag with draw < rate.
 */
export function decideFault(
  flag: FaultFlag | null,
  now: number,
  draw: number,
): { faulted: boolean; mode: FaultMode } {
  if (!flag || isExpired(flag, now)) return { faulted: false, mode: "error" };
  return { faulted: draw < flag.rate, mode: flag.mode };
}
