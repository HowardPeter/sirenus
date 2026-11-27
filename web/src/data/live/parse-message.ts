/**
 * Turns one raw Socket message into a Timeline_Event or nothing (design "Realtime", 10.12, 10.13).
 * Never throws. Only a well-formed `{ kind: "timeline", event }` envelope gives an event.
 */

/** Common fields of every stored Timeline_Event; type-specific fields pass through unchanged. */
export interface PushedTimelineEvent {
  readonly incidentId: string;
  readonly seq: number;
  readonly type: string;
  readonly at: string;
  readonly [field: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Shared by the push parser and the REST wire decoder (wire.ts), so both apply the same check. */
export function isTimelineEvent(value: unknown): value is PushedTimelineEvent {
  return (
    isRecord(value) &&
    typeof value.incidentId === "string" &&
    value.incidentId.length > 0 &&
    typeof value.seq === "number" &&
    Number.isInteger(value.seq) &&
    value.seq >= 1 &&
    typeof value.type === "string" &&
    value.type.length > 0 &&
    typeof value.at === "string" &&
    value.at.length > 0
  );
}

export function parseMessage(raw: unknown): PushedTimelineEvent | undefined {
  if (typeof raw !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.kind !== "timeline") return undefined;
  return isTimelineEvent(parsed.event) ? parsed.event : undefined;
}
