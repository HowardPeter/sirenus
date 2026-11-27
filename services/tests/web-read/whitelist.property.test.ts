// Feature: control-room-ui, Property 5: No field outside the whitelist in any reply; timeline events
// equal the stored items minus `pk` and `sk`
// **Validates: Requirements 3.5, 4.1, 4.2, 4.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWebReadHandler, type WebReadDeps } from "../../web-read/handler.js";

type Item = Readonly<Record<string, unknown>>;

const INCIDENT_FIELDS = ["incidentId", "status", "level", "summary", "occurredAt", "source", "lightLevel"];
const SECRET_FIELDS = ["waitToken", "taskToken", "ack", "roster", "phone", "oncall", "listPk", "listSk", "pk", "sk"];

const incidentItemArb = fc
  .record(
    {
      status: fc.constantFrom("open", "closed"),
      level: fc.integer({ min: 0, max: 3 }),
      summary: fc.string({ maxLength: 40 }),
      occurredAt: fc.constant("2026-11-20T10:00:00.000Z"),
      source: fc.record({
        kind: fc.constant("cloudwatch-alarm"),
        ref: fc.string({ maxLength: 20 }),
        secret: fc.string({ maxLength: 10 }),
      }),
      lightLevel: fc.integer({ min: 0, max: 3 }),
      waitToken: fc.string({ minLength: 1, maxLength: 20 }),
      ack: fc.record({ by: fc.string(), phone: fc.string() }),
      roster: fc.array(fc.record({ name: fc.string(), phone: fc.string() }), { maxLength: 3 }),
      phone: fc.string({ minLength: 1, maxLength: 12 }),
      extra: fc.string({ maxLength: 10 }),
      listPk: fc.constant("INCIDENTS"),
      listSk: fc.string({ minLength: 1, maxLength: 10 }),
    },
    { requiredKeys: ["status"] },
  )
  .chain((rest) =>
    fc.stringMatching(/^[A-Za-z0-9_-]{1,30}$/).map((id): Item => ({ pk: id, sk: "META", ...rest })),
  );

const eventArb = fc.record(
  {
    type: fc.constantFrom("opened", "call_requested", "acked", "escalated", "closed"),
    at: fc.constant("2026-11-20T10:00:05.000Z"),
    tier: fc.constantFrom(1, 2),
    name: fc.string({ maxLength: 10 }),
    detail: fc.record({ a: fc.string({ maxLength: 5 }), b: fc.integer() }),
  },
  { requiredKeys: ["type"] },
);

const timelineArb = fc.array(eventArb, { maxLength: 10 }).map((events) =>
  events.map((e, i): Item => ({ pk: "inc", sk: `E#${String(i + 1).padStart(6, "0")}`, seq: i + 1, ...e })),
);

function depsFor(incidents: readonly Item[], timeline: readonly Item[]): WebReadDeps {
  return {
    index: { queryPage: async () => ({ items: incidents }) },
    incidents: {
      getIncident: async () => incidents[0],
      queryTimeline: async () => timeline,
    },
    metrics: { getMany: async () => new Map(), put: async () => {} },
    now: () => 1_700_000_000_000,
  };
}

// `details` is allowed on the one-incident reply only (control-room-wire-fix 2.10, 3.6).
function expectWhitelisted(view: Record<string, unknown>, allowDetails = false): void {
  const allowed = allowDetails ? [...INCIDENT_FIELDS, "details"] : INCIDENT_FIELDS;
  for (const key of Object.keys(view)) expect(allowed).toContain(key);
  for (const key of SECRET_FIELDS) expect(view).not.toHaveProperty(key);
  if (view["source"] !== undefined) {
    expect(Object.keys(view["source"] as object).sort()).toEqual(["kind", "ref"]);
  }
}

describe("Property 5: reply whitelist", () => {
  it("list reply holds only whitelisted incident fields and the reply-level keys", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(incidentItemArb, { maxLength: 8 }), async (items) => {
        const handler = createWebReadHandler(depsFor(items, []));
        const res = await handler({
          routeKey: "GET /v0/incidents",
          queryStringParameters: { status: "open" },
        } as never);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body as string) as Record<string, unknown>;
        for (const key of Object.keys(body)) expect(["incidents", "serverTime", "incomplete"]).toContain(key);
        for (const view of body["incidents"] as Record<string, unknown>[]) expectWhitelisted(view);
      }),
      { numRuns: 100 },
    );
  });

  it("one-incident reply holds whitelisted fields and timeline events equal to stored items minus pk and sk", async () => {
    await fc.assert(
      fc.asyncProperty(incidentItemArb, timelineArb, async (item, timeline) => {
        const handler = createWebReadHandler(depsFor([item], timeline));
        const res = await handler({
          routeKey: "GET /v0/incidents/{id}",
          pathParameters: { id: String(item["pk"]) },
        } as never);
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body as string) as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(["incident", "serverTime", "timeline"]);
        expectWhitelisted(body["incident"] as Record<string, unknown>, true);
        const expected = timeline.map((e) => {
          const { pk: _pk, sk: _sk, ...rest } = e;
          return rest;
        });
        expect(body["timeline"]).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });
});
