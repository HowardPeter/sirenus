import type { FaultMode } from "./fault-flag.js";

export interface RequestLog {
  route: "/catalog" | "/checkout";
  status: number;
  latencyMs: number;
  /** null when no fault was applied (always null for catalog). */
  faultMode: FaultMode | null;
  /** From the API Gateway request context. */
  requestId: string;
  /** Present only when a fault produced an error message (e.g. db-timeout). */
  error?: string;
}

/** Emits exactly one structured JSON line per request. */
export function logRequest(entry: RequestLog): void {
  console.log(JSON.stringify(entry));
}
