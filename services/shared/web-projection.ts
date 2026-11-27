/** Projection and id check shared by `web-read` and `ws-push` (design "Read API"). */

/** Incident id format of `escalation-engine` 1.2: 1 to 80 letters, digits, `-` or `_`. */
const INCIDENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

/** True only for a string of the incident id format; anything else is a client error (4.4, 6.9). */
export function isValidIncidentId(value: unknown): value is string {
  return typeof value === "string" && INCIDENT_ID_PATTERN.test(value);
}

/**
 * A stored Timeline_Event item minus `pk` and `sk`, with no field added (4.3, 9.3).
 * REST and push both call this, so they cannot differ.
 */
export function projectTimelineEvent(item: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { pk: _pk, sk: _sk, ...event } = item;
  return event;
}
