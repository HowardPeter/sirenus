import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TimelineEvent } from "../../src/data/data-source";
import { CALL_EVENT_TYPES, createForwardFilter } from "../../src/virtual-phone/call-event";

/**
 * Feature: virtual-phone, Property 11: For all event streams with duplicates and other types,
 * the relay forwards only the five types, each once.
 * **Validates: Requirements 7.6**
 */

const incidentId = fc.constantFrom("inc-a", "inc-b", "inc-c");
const tier = fc.constantFrom(1 as const, 2 as const);
const level = fc.constantFrom(0 as const, 1 as const, 2 as const, 3 as const);
const at = fc.integer({ min: 0, max: 1_000_000 }).map((n) => new Date(1_700_000_000_000 + n * 1000).toISOString());
const person = { name: fc.constantFrom("Ana", "Bo"), role: fc.constantFrom("primary", "secondary") };

/** One event of any of the seven types; the key (incidentId, seq) is assigned afterwards. */
const anyEvent: fc.Arbitrary<Omit<TimelineEvent, "seq">> = fc.oneof(
  fc.record({ type: fc.constant("opened" as const), incidentId, at, sourceOccurredAt: at }),
  fc.record({ type: fc.constant("light_set" as const), incidentId, at, lightLevel: level }),
  fc.record({ type: fc.constant("call_requested" as const), incidentId, at, tier, ...person }),
  fc.record({ type: fc.constant("acked" as const), incidentId, at, tier, ...person, channel: fc.constantFrom("web" as const, "phone" as const) }),
  fc.record({ type: fc.constant("escalated" as const), incidentId, at, tier }),
  fc.record({ type: fc.constant("unacknowledged" as const), incidentId, at, tier }),
  fc.record({ type: fc.constant("closed" as const), incidentId, at, sourceOccurredAt: at }),
);

/** Distinct events (unique incidentId + seq), then a stream of indices into them, so repeats are resends. */
const scenario = fc
  .array(anyEvent, { minLength: 1, maxLength: 30 })
  .chain((raw) => {
    const events = raw.map((e, i) => ({ ...e, seq: i }) as TimelineEvent);
    return fc.record({
      events: fc.constant(events),
      stream: fc.array(fc.nat({ max: events.length - 1 }), { minLength: 1, maxLength: 80 }),
    });
  });

const FIVE: readonly string[] = CALL_EVENT_TYPES;

describe("forwarding filter (Property 11)", () => {
  it("forwards only the five types, each once", () => {
    fc.assert(
      fc.property(scenario, ({ events, stream }) => {
        const forward = createForwardFilter();
        const out = stream.map((i) => ({ i, message: forward(events[i]!) }));

        const forwardedIdx = out.filter((o) => o.message !== undefined).map((o) => o.i);
        // Only the five types leave.
        for (const i of forwardedIdx) expect(FIVE).toContain(events[i]!.type);
        // Each event once: no index forwarded twice, and every distinct five-type event in the stream is forwarded.
        expect(new Set(forwardedIdx).size).toBe(forwardedIdx.length);
        const expected = new Set(stream.filter((i) => FIVE.includes(events[i]!.type)));
        expect(new Set(forwardedIdx)).toEqual(expected);
        // The first occurrence is the one forwarded.
        for (const i of expected) expect(out.find((o) => o.i === i)!.message).toBeDefined();
        // Messages carry the event's type and incident, as a call-event, with no seq or channel.
        for (const { i, message } of out) {
          if (message === undefined) continue;
          expect(message.kind).toBe("call-event");
          expect(message.type).toBe(events[i]!.type);
          expect(message.incidentId).toBe(events[i]!.incidentId);
          expect(message).not.toHaveProperty("seq");
          expect(message).not.toHaveProperty("channel");
        }
      }),
      { numRuns: 200 },
    );
  });
});
