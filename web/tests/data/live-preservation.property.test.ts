/**
 * Preservation (control-room-wire-fix, Property 5): well-formed list and one-incident replies decode
 * to a value equal to the body for the screen fields. Observed on unfixed code, where the live
 * source returns the body as is. Details are plain objects or absent here; non-object details belong
 * to the bug condition (1.10).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createLiveSource } from "../../src/data/live/live-source";

function sourceServing(body: unknown, status = 200, rawText?: string) {
  const fetchFn = (async () => ({
    status,
    text: async () => rawText ?? JSON.stringify(body),
  })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

const level = fc.constantFrom(0, 1, 2, 3);
const tier = fc.constantFrom(1, 2);
const word = fc.stringMatching(/^[A-Za-z0-9 _-]{1,24}$/);
const isoTime = fc
  .integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 })
  .map((ms) => new Date(ms).toISOString());

const detailsArb = fc.dictionary(fc.stringMatching(/^[a-z]{1,8}$/), fc.oneof(word, fc.integer(), fc.boolean()), {
  maxKeys: 4,
});

const summaryArb = fc.record(
  {
    incidentId: word,
    status: fc.constantFrom("open", "closed"),
    summary: word,
    occurredAt: isoTime,
    level,
    lightLevel: level,
    source: fc.record({ kind: word, ref: word }),
    details: detailsArb,
  },
  { requiredKeys: ["incidentId", "status", "summary", "occurredAt"] },
);

const base = { incidentId: word, seq: fc.integer({ min: 1, max: 50 }), at: isoTime };
const eventArb = fc.oneof(
  fc.record({ ...base, type: fc.constant("opened"), sourceOccurredAt: isoTime }),
  fc.record({ ...base, type: fc.constant("light_set"), lightLevel: level }),
  fc.record({ ...base, type: fc.constant("call_requested"), tier, name: word, role: word }),
  fc.record({ ...base, type: fc.constant("acked"), tier, name: word, role: word, channel: fc.constantFrom("web", "phone") }),
  fc.record({ ...base, type: fc.constant("escalated"), tier }),
  fc.record({ ...base, type: fc.constant("unacknowledged"), tier }),
  fc.record({ ...base, type: fc.constant("closed"), sourceOccurredAt: isoTime }),
);

const serverTime = fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 });

const listArb = fc.record(
  { incidents: fc.array(summaryArb, { maxLength: 6 }), serverTime, incomplete: fc.constant(true) },
  { requiredKeys: ["incidents", "serverTime"] },
);
const detailArb = fc.record({
  incident: summaryArb,
  timeline: fc.array(eventArb, { maxLength: 8 }),
  serverTime,
});

describe("Property 5: right-shaped list and incident replies are preserved", () => {
  it("decodes a well-formed list reply to an equal value (3.1, 3.4)", async () => {
    await fc.assert(
      fc.asyncProperty(listArb, async (body) => {
        const result = await sourceServing(body).listIncidents({ status: "open" });
        expect(result).toEqual({ ok: true, value: body });
      }),
      { numRuns: 100 },
    );
  });

  it("decodes a well-formed one-incident reply to an equal value (3.1, 3.4)", async () => {
    await fc.assert(
      fc.asyncProperty(detailArb, async (body) => {
        const result = await sourceServing(body).getIncident("inc-1");
        expect(result).toEqual({ ok: true, value: body });
      }),
      { numRuns: 100 },
    );
  });

  it("keeps the failure paths of today: status errors and a non-JSON body (3.3)", async () => {
    expect(await sourceServing({}, 404).getIncident("x")).toEqual({ ok: false, error: { kind: "not_found" } });
    expect(await sourceServing({}, 500).listIncidents({ status: "open" })).toEqual({
      ok: false,
      error: { kind: "server" },
    });
    expect(await sourceServing(undefined, 200, "not json").listIncidents({ status: "open" })).toEqual({
      ok: false,
      error: { kind: "server" },
    });
  });
});
