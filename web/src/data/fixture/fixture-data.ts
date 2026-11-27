import type { ContextReply, IncidentSummary, Review, TimelineEvent } from "../data-source";

/** Static sample data for component tests. No real names, numbers or ARNs. */
export const openIncident: IncidentSummary = {
  incidentId: "inc-open-1",
  status: "open",
  level: 2,
  lightLevel: 2,
  summary: "Fixture alarm in ALARM",
  occurredAt: "2026-01-01T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: "fixture-alarm" },
};

export const closedIncident: IncidentSummary = {
  incidentId: "inc-closed-1",
  status: "closed",
  lightLevel: 0,
  summary: "Fixture alarm back to OK",
  occurredAt: "2026-01-01T08:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: "fixture-alarm" },
};

export const openTimeline: readonly TimelineEvent[] = [
  { incidentId: "inc-open-1", seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" },
  { incidentId: "inc-open-1", seq: 2, type: "light_set", at: "2026-01-01T10:00:02.000Z", lightLevel: 2 },
  { incidentId: "inc-open-1", seq: 3, type: "call_requested", at: "2026-01-01T10:00:03.000Z", tier: 1, name: "Primary", role: "primary" },
];

export const closedTimeline: readonly TimelineEvent[] = [
  { incidentId: "inc-closed-1", seq: 1, type: "opened", at: "2026-01-01T08:00:01.000Z", sourceOccurredAt: "2026-01-01T08:00:00.000Z" },
  { incidentId: "inc-closed-1", seq: 2, type: "acked", at: "2026-01-01T08:01:00.000Z", tier: 1, name: "Primary", role: "primary", channel: "web" },
  { incidentId: "inc-closed-1", seq: 3, type: "closed", at: "2026-01-01T08:10:01.000Z", sourceOccurredAt: "2026-01-01T08:10:00.000Z" },
];

export const fixtureContext: Omit<ContextReply, "incidentId"> = {
  fetchedAt: "2026-01-01T10:01:00.000Z",
  window: { from: "2026-01-01T09:45:00.000Z", to: "2026-01-01T10:01:00.000Z" },
  logs: { status: "ok", lines: [{ at: "2026-01-01T10:00:00.000Z", message: "fixture error line", group: "/aws/lambda/fixture-fn" }] },
  cloudtrail: {
    status: "ok",
    events: [
      { at: "2026-01-01T09:58:00.000Z", eventName: "UpdateFunctionConfiguration", eventSource: "lambda.amazonaws.com", resources: ["fixture-fn"], actor: "fixture-role" },
    ],
  },
};

export const fixtureReview: Review = {
  items: [
    { incidentId: "inc-closed-1", summary: closedIncident.summary, occurredAt: closedIncident.occurredAt, mttaSeconds: 59, mttrSeconds: 600, escalations: 0, channel: "web", tier: 1 },
  ],
  averageMttaSeconds: 59,
  averageMttrSeconds: 600,
};
