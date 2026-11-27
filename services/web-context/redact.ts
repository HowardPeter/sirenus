/**
 * Redaction of CloudTrail events (design "Context", Redaction; 7.2, 7.3).
 * A whitelist projection: the output is built from the permitted fields only, so a field
 * AWS adds later cannot leak. Pure; no AWS calls.
 */

/** One redacted CloudTrail event, as returned to the browser. */
export interface RedactedTrailEvent {
  /** RFC 3339 UTC; empty string when the source time is missing or invalid. */
  readonly time: string;
  readonly eventName: string;
  readonly eventSource: string;
  /** Resource names, never full ARNs. */
  readonly resources: readonly string[];
  /** Role or user name, never an ARN. */
  readonly actor: string;
}

/** Maximum events returned per context reply (7.1). */
export const MAX_TRAIL_EVENTS = 50;

const MAX_FIELD_LENGTH = 200;
const MAX_RESOURCES = 10;

/** Reduces an ARN to its last name segment; any other text is returned trimmed. */
export function shortName(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  const name = trimmed.startsWith("arn:") ? (trimmed.split(/[/:]/).pop() ?? "") : trimmed;
  return name.slice(0, MAX_FIELD_LENGTH);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_FIELD_LENGTH) : "";
}

function isoTime(value: unknown): string {
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

/** The role or user name from the raw `CloudTrailEvent` JSON, or "" when it has none. */
function actorFromRaw(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "";
  }
  const identity = asRecord(asRecord(parsed)?.["userIdentity"]);
  if (!identity) return "";
  const issuer = asRecord(asRecord(identity["sessionContext"])?.["sessionIssuer"]);
  const fromIssuer = shortName(issuer?.["userName"]);
  if (fromIssuer) return fromIssuer;
  const fromUser = shortName(identity["userName"]);
  if (fromUser) return fromUser;
  // AssumedRole ARN: arn:...:assumed-role/<role>/<session>; the role is the segment before the last.
  const arn = identity["arn"];
  if (typeof arn === "string" && arn.includes(":assumed-role/")) {
    return shortName(arn.split("/").slice(-2, -1)[0]);
  }
  return "";
}

/**
 * Projects one CloudTrail `LookupEvents` event to the permitted fields (7.2, 7.3).
 * The input is read as untyped data; nothing outside the whitelist is copied.
 */
export function redactTrailEvent(event: unknown): RedactedTrailEvent {
  const e = asRecord(event) ?? {};
  const resources = (Array.isArray(e["Resources"]) ? e["Resources"] : [])
    .map((r) => shortName(asRecord(r)?.["ResourceName"]))
    .filter((name) => name !== "")
    .slice(0, MAX_RESOURCES);
  const actor = actorFromRaw(e["CloudTrailEvent"]) || shortName(e["Username"]);
  return {
    time: isoTime(e["EventTime"]),
    eventName: text(e["EventName"]),
    eventSource: text(e["EventSource"]),
    resources,
    actor,
  };
}

/** Projects a list of events, newest first, at most 50 (7.1, 7.2, 7.3). */
export function redactTrailEvents(events: readonly unknown[] | undefined): RedactedTrailEvent[] {
  return (events ?? [])
    .map(redactTrailEvent)
    .sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
    .slice(0, MAX_TRAIL_EVENTS);
}
