// Feature: escalation-adapter, Property 6: occurredAt comes from the state timestamp, else from time
// **Validates: Requirements 7.1, 7.5, 7.6**
import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { occurredAtSource, toIncidentEvent } from "../../../cloudwatch-adapter/mapper.js";
import { normalizeTimestamp } from "../../../cloudwatch-adapter/timestamp.js";
import { badTimestampArb, mappableAlarmEventArb, timestampArb } from "../../support/generators.js";

const RUNS = 200;

type Slot = "good" | "bad";

/** Put a chosen state timestamp and event time into a generated event. */
function withTimes(event: Record<string, unknown>, stateTs: unknown, time: unknown): Record<string, unknown> {
  const detail = event["detail"] as Record<string, unknown>;
  const state = detail["state"] as Record<string, unknown>;
  return { ...event, time, detail: { ...detail, state: { ...state, timestamp: stateTs } } };
}

const caseArb = fc.record({
  event: mappableAlarmEventArb,
  stateSlot: fc.constantFrom<Slot>("good", "bad"),
  timeSlot: fc.constantFrom<Slot>("good", "bad"),
  goodState: timestampArb,
  goodTime: timestampArb,
  badState: badTimestampArb,
  badTime: badTimestampArb,
});

describe("Property 6: occurredAt comes from the state timestamp, else from time", () => {
  it("uses the state timestamp when it parses, else time, else skips with timestamp_unparseable", () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const stateTs = c.stateSlot === "good" ? c.goodState.text : c.badState;
        const time = c.timeSlot === "good" ? c.goodTime.text : c.badTime;
        const event = withTimes(c.event, stateTs, time);
        const out = toIncidentEvent(event);
        const source = occurredAtSource(event);

        if (c.stateSlot === "good") {
          // Requirements 7.1: state timestamp wins, whatever time holds.
          expect(source).toBe("state_timestamp");
          expect("occurredAt" in out).toBe(true);
          expect((out as { occurredAt: string }).occurredAt).toBe(normalizeTimestamp(c.goodState.text));
          expect(Date.parse((out as { occurredAt: string }).occurredAt)).toBe(c.goodState.epochMs);
        } else if (c.timeSlot === "good") {
          // Requirements 7.5: fall back to the event time.
          expect(source).toBe("event_time");
          expect("occurredAt" in out).toBe(true);
          expect((out as { occurredAt: string }).occurredAt).toBe(normalizeTimestamp(c.goodTime.text));
          expect(Date.parse((out as { occurredAt: string }).occurredAt)).toBe(c.goodTime.epochMs);
        } else {
          // Requirements 7.6: neither parses.
          expect(source).toBeUndefined();
          expect(out).toEqual({
            skip: "timestamp_unparseable",
            eventId: c.event["id"],
          });
        }
      }),
      { numRuns: RUNS },
    );
  });
});
