/* eslint-disable */
/**
 * GENERATED from contracts/incident-event/v0/schema.json. Do not edit by hand.
 * Regenerate with: cd contracts/incident-event && npm run gen
 */

/**
 * The event an alert-source adapter sends into the Sirenus core. 'open' starts an incident (or raises an open one); 'resolve' closes it. A new alert source is a new adapter emitting this event. No PII and no on-call contact data: the core resolves the roster itself.
 */
export type IncidentEventV0 = OpenIncidentEvent | ResolveIncidentEvent;
/**
 * Contract major version. Always "0" in this folder.
 */
export type SchemaVersion = "0";
/**
 * Unique per source event and stable across redeliveries of the same event (CloudWatch adapter: the EventBridge event id). Lets the core drop duplicates.
 */
export type EventId = string;
/**
 * Severity requested by the source. 1 = Whisper (LATER, burn rate rising, no call), 2 = Awake (page). Level 3 is set only by the core on escalation; level 0 is expressed by 'resolve'.
 */
export type Level = 1 | 2;
/**
 * Opaque key, built by the adapter, identifying the thing that alarms. At most one open incident per key. CloudWatch adapter: the alarm ARN. The core never parses it.
 */
export type DedupKey = string;
/**
 * One line of plain English that The Operator reads aloud and the UI shows. No SSML or markup, no PII.
 */
export type Summary = string;
/**
 * When the source changed state (not when the adapter ran), RFC 3339 in UTC with a 'Z' suffix. Start point for MTTA and MTTR. Adapters must normalize offsets such as CloudWatch's '+0000'.
 */
export type OccurredAt = string;

/**
 * The source went into an alerting state (CloudWatch: ALARM). Opens an incident for dedupKey, or raises the level of the one already open. Never lowers it.
 */
export interface OpenIncidentEvent {
  schemaVersion: SchemaVersion;
  eventId: EventId;
  action: "open";
  level: Level;
  dedupKey: DedupKey;
  source: IncidentSource;
  summary: Summary;
  occurredAt: OccurredAt;
  details?: Details;
}
/**
 * Where the event came from.
 */
export interface IncidentSource {
  /**
   * Adapter kind, lowercase kebab-case. Known: "cloudwatch-alarm", "manual".
   */
  kind: string;
  /**
   * Source-native reference to the alerting thing (CloudWatch: the alarm ARN).
   */
  ref: string;
}
/**
 * Source-specific detail for display only. The core must never branch on it. No PII.
 */
export interface Details {
  [k: string]: unknown | undefined;
}
/**
 * The source went back to normal (CloudWatch: OK). Closes the open incident for dedupKey; a no-op if none is open. Carries no level: resolving means level 0.
 */
export interface ResolveIncidentEvent {
  schemaVersion: SchemaVersion;
  eventId: EventId;
  action: "resolve";
  dedupKey: DedupKey;
  source: IncidentSource;
  summary: Summary;
  occurredAt: OccurredAt;
  details?: Details;
}
