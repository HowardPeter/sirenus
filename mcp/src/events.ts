import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../contracts/incident-event/v0/types.js";

export const SOURCE = { kind: "manual", ref: "sirenus-mcp" } as const;

export const DEFAULT_OPEN_SUMMARY = "Fake page from sirenus-mcp.";
export const DEFAULT_RESOLVE_SUMMARY = "Fake page from sirenus-mcp is over.";

export function dedupKeyFor(runId: string): string {
  return `manual:sirenus-mcp:${runId}`;
}

/** RFC 3339 UTC with a Z suffix, no offset. */
function utc(now: Date): string {
  return now.toISOString();
}

export function buildOpenEvent(args: {
  eventId: string;
  dedupKey: string;
  level: 1 | 2;
  summary: string;
  now: Date;
}): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: args.eventId,
    action: "open",
    level: args.level,
    dedupKey: args.dedupKey,
    source: { ...SOURCE },
    summary: args.summary,
    occurredAt: utc(args.now),
  };
}

export function buildResolveEvent(args: { eventId: string; dedupKey: string; now: Date }): ResolveIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: args.eventId,
    action: "resolve",
    dedupKey: args.dedupKey,
    source: { ...SOURCE },
    summary: DEFAULT_RESOLVE_SUMMARY,
    occurredAt: utc(args.now),
  };
}
