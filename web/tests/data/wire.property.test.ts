/**
 * Wire module properties (control-room-wire-fix):
 * P1 generated review and context wire replies map per design (2.1-2.6),
 * P2 generated malformed bodies give a `server` DataError and never throw (2.7),
 * P5 a one-incident reply with non-object `details` decodes without `details` and without error (2.14).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createLiveSource } from "../../src/data/live/live-source";

function sourceServing(body: unknown, rawText?: string) {
  const fetchFn = (async () => ({
    status: 200,
    text: async () => rawText ?? JSON.stringify(body),
  })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

const RUNS = { numRuns: 100 };
const word = fc.stringMatching(/^[A-Za-z0-9 _-]{1,24}$/);
const isoTime = fc
  .integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 })
  .map((ms) => new Date(ms).toISOString());
const epochMs = fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 });
const ms = fc.integer({ min: 0, max: 10_000_000 });
const nullableMs = fc.option(ms, { nil: null });

// ---------------------------------------------------------------- Property 1: review

const wireReviewItem = fc.record({
  incidentId: word,
  summary: word,
  occurredAt: isoTime,
  metrics: fc.record({
    mttaMs: nullableMs,
    mttrMs: nullableMs,
    escalations: fc.integer({ min: 0, max: 5 }),
    channel: fc.constantFrom("web", "phone", null),
    tier: fc.constantFrom(1, 2, null),
  }),
});

const wireReview = fc.record(
  {
    incidents: fc.array(wireReviewItem, { maxLength: 6 }),
    averages: fc.oneof(fc.constant(null), fc.record({ mttaMs: nullableMs, mttrMs: nullableMs })),
    incomplete: fc.constant(true),
  },
  { requiredKeys: ["incidents", "averages"] },
);

describe("Property 1: review wire replies map to the screen type", () => {
  it("converts ms to seconds, flattens metrics and drops null values (2.1, 2.2, 2.3)", async () => {
    await fc.assert(
      fc.asyncProperty(wireReview, async (wire) => {
        const result = await sourceServing(wire).getReview();
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const review = result.value;
        expect(review.items).toHaveLength(wire.incidents.length);
        wire.incidents.forEach((w, i) => {
          const item = review.items[i]!;
          expect(item.incidentId).toBe(w.incidentId);
          expect(item.summary).toBe(w.summary);
          expect(item.occurredAt).toBe(w.occurredAt);
          expect(item.escalations).toBe(w.metrics.escalations);
          expect(item.mttaSeconds).toBe(w.metrics.mttaMs === null ? undefined : w.metrics.mttaMs / 1000);
          expect(item.mttrSeconds).toBe(w.metrics.mttrMs === null ? undefined : w.metrics.mttrMs / 1000);
          expect(item.channel).toBe(w.metrics.channel ?? undefined);
          expect(item.tier).toBe(w.metrics.tier ?? undefined);
          expect("mttaSeconds" in item).toBe(w.metrics.mttaMs !== null);
        });
        const a = wire.averages;
        expect(review.averageMttaSeconds).toBe(a?.mttaMs == null ? undefined : a.mttaMs / 1000);
        expect(review.averageMttrSeconds).toBe(a?.mttrMs == null ? undefined : a.mttrMs / 1000);
        expect(review.incomplete).toBe(wire.incomplete);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------- Property 1: context

const logLine = fc.record({ time: isoTime, message: word, group: word });
const trailEvent = fc.record({
  time: fc.oneof(isoTime, fc.constant("")),
  eventName: word,
  eventSource: word,
  resources: fc.array(word, { maxLength: 3 }),
  actor: word,
});

const wireContext = fc.record(
  {
    incidentId: word,
    fetchedAt: epochMs,
    window: fc.record({ start: isoTime, end: isoTime }),
    logs: fc.record({
      status: fc.constantFrom("ok", "partial", "error"),
      lines: fc.array(logLine, { maxLength: 5 }),
    }),
    cloudtrail: fc.record({
      status: fc.constantFrom("ok", "throttled", "error"),
      events: fc.array(trailEvent, { maxLength: 5 }),
    }),
  },
  { requiredKeys: ["incidentId", "fetchedAt"] },
);

describe("Property 1: context wire replies map to the screen type", () => {
  it("maps time to at, fetchedAt to ISO, start/end to from/to, and keeps absent sections absent (2.4, 2.5, 2.6)", async () => {
    await fc.assert(
      fc.asyncProperty(wireContext, async (wire) => {
        const result = await sourceServing(wire).getContext(wire.incidentId);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const ctx = result.value;
        expect(ctx.incidentId).toBe(wire.incidentId);
        expect(ctx.fetchedAt).toBe(new Date(wire.fetchedAt).toISOString());
        expect(ctx.window).toEqual(
          wire.window === undefined ? undefined : { from: wire.window.start, to: wire.window.end },
        );
        expect("logs" in ctx).toBe(wire.logs !== undefined);
        if (wire.logs !== undefined) {
          expect(ctx.logs).toEqual({
            status: wire.logs.status,
            lines: wire.logs.lines.map((l) => ({ at: l.time, message: l.message, group: l.group })),
          });
        }
        if (wire.cloudtrail !== undefined) {
          expect(ctx.cloudtrail).toEqual({
            status: wire.cloudtrail.status,
            events: wire.cloudtrail.events.map(({ time, ...rest }) => ({ at: time, ...rest })),
          });
        } else {
          expect("cloudtrail" in ctx).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("maps the other-account reply without a window (2.5)", async () => {
    const wire = { incidentId: "inc-1", fetchedAt: 1_795_000_000_000, skipped: "other_account" };
    const result = await sourceServing(wire).getContext("inc-1");
    expect(result).toEqual({
      ok: true,
      value: { incidentId: "inc-1", fetchedAt: new Date(1_795_000_000_000).toISOString(), skipped: "other_account" },
    });
  });
});

// ---------------------------------------------------------------- Property 2

type Route = "list" | "incident" | "review" | "context";
const call = (route: Route, source: ReturnType<typeof sourceServing>) =>
  route === "list"
    ? source.listIncidents({ status: "open" })
    : route === "incident"
      ? source.getIncident("inc-1")
      : route === "review"
        ? source.getReview()
        : source.getContext("inc-1");

const serverError = { ok: false, error: { kind: "server" } };
const routeArb = fc.constantFrom<Route>("list", "incident", "review", "context");
const wrongValue = fc.oneof(fc.string(), fc.boolean(), fc.constant(null), fc.integer());
/** Required keys per route; a wrong value in any of them is a wrong shape. */
const requiredKeys: Record<Route, readonly string[]> = {
  list: ["incidents", "serverTime"],
  incident: ["incident", "timeline", "serverTime"],
  review: ["incidents", "averages"],
  context: ["incidentId", "fetchedAt"],
};
// `averages` accepts null on the review route, so null is not a wrong value there.
// Numeric keys accept integers, so integers are not wrong values there.
const wrongFor = (key: string) =>
  key === "averages"
    ? fc.oneof(fc.string(), fc.boolean(), fc.integer())
    : key === "serverTime" || key === "fetchedAt"
      ? fc.oneof(fc.string(), fc.boolean(), fc.constant(null))
      : key === "incidentId"
        ? fc.oneof(fc.integer(), fc.boolean(), fc.constant(null))
        : wrongValue;
const validBody: Record<Route, Record<string, unknown>> = {
  list: { incidents: [], serverTime: 1 },
  incident: {
    incident: { incidentId: "a", status: "open", summary: "s", occurredAt: "2026-01-01T00:00:00.000Z" },
    timeline: [],
    serverTime: 1,
  },
  review: { incidents: [], averages: null },
  context: { incidentId: "a", fetchedAt: 1_795_000_000_000 },
};

describe("Property 2: malformed bodies give a server error and never throw", () => {
  it("non-object JSON bodies (2.7)", async () => {
    const nonObject = fc.oneof(
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.integer(), { maxLength: 3 }),
    );
    await fc.assert(
      fc.asyncProperty(routeArb, nonObject, async (route, body) => {
        expect(await call(route, sourceServing(body))).toEqual(serverError);
      }),
      RUNS,
    );
  });

  it("a required field of the wrong type (2.7)", async () => {
    const wrongField = routeArb.chain((route) =>
      fc.constantFrom(...requiredKeys[route]).chain((key) => wrongFor(key).map((value) => ({ route, key, value }))),
    );
    await fc.assert(
      fc.asyncProperty(wrongField, async ({ route, key, value }) => {
        const body = { ...validBody[route], [key]: value };
        expect(await call(route, sourceServing(body))).toEqual(serverError);
      }),
      RUNS,
    );
  });

  it("a missing required field (2.7)", async () => {
    await fc.assert(
      fc.asyncProperty(routeArb, fc.constantFrom(0, 1), async (route, which) => {
        const keys = requiredKeys[route];
        const key = keys[which % keys.length]!;
        const { [key]: _removed, ...body } = validBody[route];
        expect(await call(route, sourceServing(body))).toEqual(serverError);
      }),
      RUNS,
    );
  });

  it("a list entry of the wrong type (2.7)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<Route>("list", "review"), wrongValue, async (route, entry) => {
        const body = { ...validBody[route], incidents: [entry] };
        expect(await call(route, sourceServing(body))).toEqual(serverError);
      }),
      RUNS,
    );
  });

  it("a body that is not JSON (2.7)", async () => {
    await fc.assert(
      fc.asyncProperty(routeArb, fc.string(), async (route, text) => {
        expect(await call(route, sourceServing(undefined, `<${text}`))).toEqual(serverError);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------- Property 5: non-object details

describe("Property 5: non-object details are dropped, not an error", () => {
  it("array, string or null details decode without details (2.14)", async () => {
    const badDetails = fc.oneof(
      fc.array(fc.oneof(word, fc.integer()), { maxLength: 4 }),
      fc.string(),
      fc.constant(null),
    );
    await fc.assert(
      fc.asyncProperty(badDetails, word, isoTime, async (details, summary, occurredAt) => {
        const incident = { incidentId: "inc-1", status: "open", summary, occurredAt };
        const body = { incident: { ...incident, details }, timeline: [], serverTime: 1_795_000_000_000 };
        const result = await sourceServing(body).getIncident("inc-1");
        expect(result).toEqual({ ok: true, value: { incident, timeline: [], serverTime: 1_795_000_000_000 } });
        if (result.ok) expect("details" in result.value.incident).toBe(false);
      }),
      RUNS,
    );
  });
});
