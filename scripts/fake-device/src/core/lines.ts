import type { DeviceSignalV0 } from "../../../../contracts/device-signal/v0/types.ts";

/**
 * Probe and retained line builders, and the (incidentId, level) pair dedup.
 * Pure: no I/O, no clock. Every builder returns one JSON object as a string
 * with no trailing newline; the sink adds it. Fields are named one by one,
 * never spread from the message, so a new contract field cannot leak out.
 */

/** Pairs already announced in this run. Never cleared by a reconnect or a No_Signal. */
export type AnnouncedPairs = ReadonlySet<string>;

export const emptyPairs: AnnouncedPairs = new Set<string>();

function pairKey(incidentId: string, level: number): string {
  // JSON array form cannot collide, whatever characters the id holds.
  return JSON.stringify([incidentId, level]);
}

/** Returns whether the pair is new and the pair set to use next. The input set is not changed. */
export function markPair(
  seen: AnnouncedPairs,
  message: Pick<DeviceSignalV0, "incidentId" | "level">,
): { isNew: boolean; seen: AnnouncedPairs } {
  const key = pairKey(message.incidentId, message.level);
  if (seen.has(key)) return { isNew: false, seen };
  const next = new Set(seen);
  next.add(key);
  return { isNew: true, seen: next };
}

/** Local clock value as ISO 8601 UTC with milliseconds and a trailing Z. */
export function formatReceivedAt(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

export function readyLine(thing: string): string {
  return JSON.stringify({ event: "ready", thing });
}

export function levelLine(message: DeviceSignalV0, retained: boolean, nowMs: number): string {
  return JSON.stringify({
    event: "level",
    incidentId: message.incidentId,
    level: message.level,
    seq: message.seq,
    at: message.at,
    receivedAt: formatReceivedAt(nowMs),
    retained: retained === true,
  });
}

export function dropLine(message: DeviceSignalV0): string {
  return JSON.stringify({
    event: "drop",
    incidentId: message.incidentId,
    level: message.level,
    seq: message.seq,
  });
}

export function invalidLine(): string {
  return JSON.stringify({ event: "invalid" });
}

export function noSignalLine(): string {
  return JSON.stringify({ event: "no-signal" });
}

export function offlineLine(): string {
  return JSON.stringify({ event: "offline" });
}
