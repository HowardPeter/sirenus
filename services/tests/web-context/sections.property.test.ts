// Feature: control-room-ui, Property 9: A failure in one section leaves the other with its own status
// **Validates: Requirements 6.7, 7.4**
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ClientsResult } from "../../web-context/clients.js";
import type { CloudTrailSection } from "../../web-context/cloudtrail-reader.js";
import {
  createWebContextHandler,
  type ContextCacheStore,
  type ContextIncidentReader,
  type StoredContextItem,
} from "../../web-context/handler.js";
import type { LogsResult } from "../../web-context/logs-reader.js";

const ACCOUNT = "123456789012";
const REGION = "us-east-1";
const FUNCTION_ARN = `arn:aws:lambda:${REGION}:${ACCOUNT}:function:dev-web-context`;
const ALARM_ARN = `arn:aws:cloudwatch:${REGION}:${ACCOUNT}:alarm:demo-composite`;
const INCIDENT_ID = "inc-1";
const NOW = Date.parse("2026-11-20T12:00:00Z");

type LogsOutcome = "ok" | "partial" | "throws" | "error";
type TrailOutcome = "ok" | "throttled" | "throws" | "error";
const logsOutcomeArb = fc.constantFrom<LogsOutcome>("ok", "partial", "throws", "error");
const trailOutcomeArb = fc.constantFrom<TrailOutcome>("ok", "throttled", "throws", "error");

/** The status the reply must show for a section, from what its own reader did. */
function expectedStatus(outcome: string): string {
  return outcome === "throws" ? "error" : outcome;
}

function logsFor(outcome: LogsOutcome): Promise<LogsResult> {
  if (outcome === "throws") return Promise.reject(new Error("boom"));
  if (outcome === "error") return Promise.resolve({ status: "error", lines: [] });
  return Promise.resolve({
    status: outcome,
    lines: [{ time: "2026-11-20T11:59:00Z", message: "error: x", group: "/aws/lambda/demo" }],
  });
}

function trailFor(outcome: TrailOutcome): Promise<CloudTrailSection> {
  if (outcome === "throws") return Promise.reject(new Error("boom"));
  if (outcome === "throttled" || outcome === "error") return Promise.resolve({ status: outcome, events: [] });
  return Promise.resolve({ status: "ok", events: [] });
}

async function callHandler(logs: LogsOutcome, trail: TrailOutcome) {
  const incidents: ContextIncidentReader = {
    getIncident: async () => ({
      occurredAt: "2026-11-20T11:50:00Z",
      source: { kind: "cloudwatch-alarm", ref: ALARM_ARN },
    }),
    getLastEvent: async () => undefined,
  };
  const cache: ContextCacheStore = {
    get: async (): Promise<StoredContextItem | undefined> => undefined,
    put: async () => undefined,
  };
  const handler = createWebContextHandler({
    incidents,
    cache,
    getClients: (): ClientsResult => ({ ok: true, clients: {} as never }),
    readLogs: () => logsFor(logs),
    readCloudTrail: () => trailFor(trail),
    now: () => NOW,
  });
  const event = { pathParameters: { id: INCIDENT_ID }, queryStringParameters: {} } as unknown as APIGatewayProxyEventV2;
  const res = (await handler(event, { invokedFunctionArn: FUNCTION_ARN } as Context)) as {
    statusCode: number;
    body: string;
  };
  return { statusCode: res.statusCode, body: JSON.parse(res.body) as Record<string, any> };
}

describe("Property 9: section isolation", () => {
  it("each section shows its own status whatever the other section did", async () => {
    await fc.assert(
      fc.asyncProperty(logsOutcomeArb, trailOutcomeArb, async (logs, trail) => {
        const { statusCode, body } = await callHandler(logs, trail);
        expect(statusCode).toBe(200);
        expect(body.logs.status).toBe(expectedStatus(logs));
        expect(body.cloudtrail.status).toBe(expectedStatus(trail));
        // A failed section carries no data; a healthy one keeps its data.
        if (logs === "ok" || logs === "partial") expect(body.logs.lines).toHaveLength(1);
        else expect(body.logs.lines).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  it("a failing logs reader leaves a healthy CloudTrail section, and the reverse", async () => {
    const a = await callHandler("throws", "ok");
    expect(a.body.logs.status).toBe("error");
    expect(a.body.cloudtrail.status).toBe("ok");
    const b = await callHandler("ok", "throws");
    expect(b.body.logs.status).toBe("ok");
    expect(b.body.cloudtrail.status).toBe("error");
  });
});
