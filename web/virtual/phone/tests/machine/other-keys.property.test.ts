// Feature: virtual-phone, Property 6: a key other than 1 or 9 leaves the state and the key wait unchanged.
// **Validates: Requirements 4.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo } from "../../src/messages";
import { type PhoneEvent, type TimerName, initialState, reduce } from "../../src/phone-machine";

const TIMERS: TimerName[] = ["hello", "link", "key-wait", "audio-wait", "ack-wait", "closed"];
const AT = "2026-11-20T10:00:00Z";

const call = (type: CallInfo["type"], incidentId: string, tier: 1 | 2): PhoneEvent => ({
  type: "message",
  message: { kind: "call-event", type, incidentId, at: AT, tier },
});

// Any event, weighted so runs reach Ringing, In_Call (all audio states), Missed, Result and Closed.
const anyEvent: fc.Arbitrary<PhoneEvent> = fc.oneof(
  { arbitrary: fc.constantFrom<PhoneEvent>({ type: "answer", now: 1000 }), weight: 3 },
  fc
    .tuple(
      fc.constantFrom<CallInfo["type"]>("call_requested", "acked", "escalated", "unacknowledged", "closed"),
      fc.constantFrom("inc-a", "inc-b"),
      fc.constantFrom<1 | 2>(1, 2),
    )
    .map(([type, id, tier]) => call(type, id, tier)),
  fc.constantFrom(...TIMERS).map((timer): PhoneEvent => ({ type: "timer", timer })),
  fc.constantFrom("1", "9").map((key): PhoneEvent => ({ type: "key", key })),
  fc.constantFrom<PhoneEvent>(
    { type: "load" },
    { type: "decline" },
    { type: "hangup" },
    { type: "audio-ended" },
    { type: "audio-error" },
    { type: "message", message: { kind: "heartbeat" } },
  ),
  fc.constantFrom("a0", "a1", "a2").chain((requestId) =>
    fc.boolean().map(
      (ok): PhoneEvent => ({
        type: "message",
        message: ok
          ? { kind: "audio-reply", requestId, ok: true, bytes: new ArrayBuffer(1), mime: "audio/mpeg" }
          : { kind: "audio-reply", requestId, ok: false },
      }),
    ),
  ),
);

const otherKey = fc
  .oneof(fc.constantFrom("0", "2", "3", "4", "5", "6", "7", "8", "*", "#", "", "11", " "), fc.string())
  .filter((k) => k !== "1" && k !== "9");

describe("Feature: virtual-phone, Property 6: other keys", () => {
  it("a key other than 1 or 9 changes no state and emits no command, whatever the state", () => {
    fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 30 }), otherKey, (events, key) => {
        let state = initialState;
        for (const event of events) state = reduce(state, event).state;
        const step = reduce(state, { type: "key", key });
        expect(step.state).toBe(state);
        expect(step.commands).toEqual([]); // no arm or clear: the key wait is untouched
      }),
      { numRuns: 300 },
    );
  });
});
