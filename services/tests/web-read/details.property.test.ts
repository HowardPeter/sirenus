// Feature: control-room-wire-fix, Property 4: Details only in the one-incident reply
// **Validates: Requirements 2.10, 2.11, 3.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWebReadHandler, type WebReadDeps } from "../../web-read/handler.js";

type Item = Readonly<Record<string, unknown>>;

const INCIDENT_FIELDS = ["incidentId", "status", "level", "summary", "occurredAt", "source", "lightLevel"];

const incidentItemArb = fc
  .record(
    {
      status: fc.constant("closed"),
      level: fc.integer({ min: 0, max: 3 }),
      summary: fc.string({ maxLength: 40 }),
      occurredAt: fc.constant("2026-11-20T10:00:00.000Z"),
      source: fc.record({ kind: fc.constant("cloudwatch-alarm"), ref: fc.string({ maxLength: 20 }) }),
      lightLevel: fc.integer({ min: 0, max: 3 }),
      details: fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.jsonValue(), { maxKeys: 5 }),
      waitToken: fc.string({ minLength: 1, maxLength: 20 }),
      extra: fc.string({ maxLength: 10 }),
    },
    { requiredKeys: ["status"] },
  )
  .chain((rest) =>
    fc.stringMatching(/^[A-Za-z0-9_-]{1,30}$/).map((id): Item => ({ pk: id, sk: "META", ...rest })),
  );

function depsFor(item: Item): WebReadDeps {
  return {
    index: { queryPage: async () => ({ items: [item] }) },
    incidents: { getIncident: async () => item, queryTimeline: async () => [] },
    metrics: { getMany: async () => new Map(), put: async () => {} },
    now: () => 1_700_000_000_000,
  };
}

async function call(item: Item, event: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await createWebReadHandler(depsFor(item))(event as never);
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body as string) as Record<string, unknown>;
}

describe("Property 4: details only in the one-incident reply", () => {
  it("one-incident reply carries details exactly when the item has it, and no other field outside the whitelist", async () => {
    await fc.assert(
      fc.asyncProperty(incidentItemArb, async (item) => {
        const body = await call(item, {
          routeKey: "GET /v0/incidents/{id}",
          pathParameters: { id: String(item["pk"]) },
        });
        const view = body["incident"] as Record<string, unknown>;
        expect("details" in view).toBe("details" in item);
        if ("details" in item) expect(view["details"]).toEqual(item["details"]);
        for (const key of Object.keys(view)) expect([...INCIDENT_FIELDS, "details"]).toContain(key);
      }),
      { numRuns: 100 },
    );
  });

  it("list and review replies never carry details", async () => {
    await fc.assert(
      fc.asyncProperty(incidentItemArb, async (item) => {
        const list = await call(item, { routeKey: "GET /v0/incidents", queryStringParameters: { status: "closed" } });
        for (const view of list["incidents"] as Record<string, unknown>[]) {
          expect(view).not.toHaveProperty("details");
          for (const key of Object.keys(view)) expect(INCIDENT_FIELDS).toContain(key);
        }
        const review = await call(item, { routeKey: "GET /v0/review" });
        for (const view of review["incidents"] as Record<string, unknown>[]) {
          expect(view).not.toHaveProperty("details");
          for (const key of Object.keys(view)) expect([...INCIDENT_FIELDS, "metrics"]).toContain(key);
        }
      }),
      { numRuns: 100 },
    );
  });
});
