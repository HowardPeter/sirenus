/**
 * CloudTrail reader of the Context_API (design "Context", CloudTrail reader; 7.1, 7.4).
 * One `LookupEvents` call for write events, no pagination, so one build costs one call against
 * the account limit of 2 calls per second. The client comes from the factory in `clients.ts`.
 */
import { LookupEventsCommand } from "@aws-sdk/client-cloudtrail";
import type { ContextClients } from "./clients";
import { MAX_TRAIL_EVENTS, redactTrailEvents, type RedactedTrailEvent } from "./redact";
import type { Window } from "./scope";

export type CloudTrailSection =
  | { readonly status: "ok"; readonly events: readonly RedactedTrailEvent[] }
  | { readonly status: "throttled" | "error"; readonly events: readonly [] };

export interface ReadCloudTrailInput {
  readonly clients: ContextClients;
  readonly window: Window;
}

const THROTTLE_NAMES = new Set(["ThrottlingException", "Throttling", "TooManyRequestsException", "RequestLimitExceeded"]);

function isThrottle(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return (typeof e.name === "string" && THROTTLE_NAMES.has(e.name)) || e.$metadata?.httpStatusCode === 429;
}

export async function readCloudTrail(input: ReadCloudTrailInput): Promise<CloudTrailSection> {
  const { clients, window } = input;
  try {
    const reply = await clients.cloudtrail.send(
      new LookupEventsCommand({
        StartTime: new Date(window.startMs),
        EndTime: new Date(window.endMs),
        LookupAttributes: [{ AttributeKey: "ReadOnly", AttributeValue: "false" }],
        MaxResults: MAX_TRAIL_EVENTS,
      }),
    );
    return { status: "ok", events: redactTrailEvents(reply.Events) };
  } catch (err) {
    return { status: isThrottle(err) ? "throttled" : "error", events: [] };
  }
}
