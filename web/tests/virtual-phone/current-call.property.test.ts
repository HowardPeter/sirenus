import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deriveCurrentCall } from "../../src/virtual-phone/call-event";
import type { TimelineEvent } from "../../src/data/data-source";

// Feature: virtual-phone, Property 10
// Current_Call is the latest `call_requested` with no later `acked`, `escalated`,
// `unacknowledged` or `closed`, or none.
// **Validates: Requirements 12.1, 12.2**

const TYPES = ["opened", "light_set", "call_requested", "acked", "escalated", "unacknowledged", "closed"] as const;
const ENDING = new Set<string>(["acked", "escalated", "unacknowledged", "closed"]);
const BASE_MS = Date.parse("2026-12-01T00:00:00.000Z");

function makeEvent(type: (typeof TYPES)[number], incidentId: string, seq: number, atMs: number): TimelineEvent {
  const at = new Date(atMs).toISOString();
  const base = { incidentId, seq, at };
  switch (type) {
    case "opened":
      return { ...base, type, sourceOccurredAt: at };
    case "light_set":
      return { ...base, type, lightLevel: 2 };
    case "call_requested":
      return { ...base, type, tier: 1, name: `n${seq}`, role: "primary" };
    case "acked":
      return { ...base, type, tier: 1, name: "n", role: "primary", channel: "phone" };
    case "escalated":
    case "unacknowledged":
      return { ...base, type, tier: 1 };
    case "closed":
      return { ...base, type, sourceOccurredAt: at };
  }
}

/** A timeline with strictly increasing `seq` and non-decreasing `at`, in the stored order. */
const timelineArb = (incidentId: string): fc.Arbitrary<TimelineEvent[]> =>
  fc
    .array(fc.record({ type: fc.constantFrom(...TYPES), gap: fc.integer({ min: 0, max: 5000 }) }), { maxLength: 12 })
    .map((steps) => {
      let t = BASE_MS;
      return steps.map((s, i) => makeEvent(s.type, incidentId, i + 1, (t += s.gap)));
    });

/** Reference model: unended latest call of each timeline; latest `at` wins, a tie keeps the earlier timeline. */
function model(timelines: TimelineEvent[][]): TimelineEvent | undefined {
  let best: TimelineEvent | undefined;
  for (const tl of timelines) {
    const calls = tl.filter((e) => e.type === "call_requested");
    const last = calls[calls.length - 1];
    if (!last) continue;
    if (tl.some((e) => ENDING.has(e.type) && e.seq > last.seq)) continue;
    if (!best || Date.parse(last.at) > Date.parse(best.at)) best = last;
  }
  return best;
}

describe("Property 10: Current_Call", () => {
  it("single timeline: the latest call_requested with no later ending event, else none", () => {
    fc.assert(
      fc.property(timelineArb("inc-1"), (tl) => {
        const got = deriveCurrentCall([tl]);
        const calls = tl.filter((e) => e.type === "call_requested");
        const last = calls[calls.length - 1];
        const live = last !== undefined && !tl.some((e) => ENDING.has(e.type) && e.seq > last.seq);
        if (!live) {
          expect(got).toBeUndefined();
        } else {
          expect(got).toMatchObject({ type: "call_requested", incidentId: "inc-1", at: last.at });
        }
      }),
      { numRuns: 200 },
    );
  });

  it("several open incidents: matches the reference model", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4 }).chain((n) =>
          fc.tuple(...Array.from({ length: n }, (_, i) => timelineArb(`inc-${i}`))),
        ),
        (timelines) => {
          const got = deriveCurrentCall(timelines);
          const want = model(timelines);
          if (!want) {
            expect(got).toBeUndefined();
          } else {
            expect(got).toMatchObject({ type: "call_requested", incidentId: want.incidentId, at: want.at });
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("an ending event before the call does not cancel it; one after does", () => {
    fc.assert(
      fc.property(fc.constantFrom("acked", "escalated", "unacknowledged", "closed" as const), (end) => {
        const before = [makeEvent(end, "i", 1, BASE_MS), makeEvent("call_requested", "i", 2, BASE_MS + 1)];
        const after = [makeEvent("call_requested", "i", 1, BASE_MS), makeEvent(end, "i", 2, BASE_MS + 1)];
        expect(deriveCurrentCall([before])).toBeDefined();
        expect(deriveCurrentCall([after])).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
