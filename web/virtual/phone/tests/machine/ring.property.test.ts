// Feature: virtual-phone, Property 2: Ringing ends only by Decline or by `escalated`,
// `unacknowledged`, `acked`, `closed` for the followed Incident, never by a tick.
// **Validates: Requirements 3.7, 3.8, 3.9**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo } from "../../src/messages";
import {
  type PhoneEvent,
  type PhoneState,
  type TimerName,
  initialState,
  reduce,
} from "../../src/phone-machine";

const TIMERS: TimerName[] = ["hello", "link", "key-wait", "audio-wait", "ack-wait", "closed"];
const INCIDENT = "inc-followed";
const AT = "2026-11-20T10:00:00Z";

const call = (type: CallInfo["type"], incidentId: string, tier?: 1 | 2): PhoneEvent => ({
  type: "message",
  message: { kind: "call-event", type, incidentId, at: AT, ...(tier ? { tier } : {}) },
});

function ringing(tier: 1 | 2): PhoneState {
  const step = reduce(initialState, call("call_requested", INCIDENT, tier));
  expect(step.state.screen).toBe("ringing");
  return step.state;
}

// Events that must leave Ringing untouched: ticks and everything else that is not a listed ender.
const nonEnding: fc.Arbitrary<PhoneEvent> = fc.oneof(
  fc.constantFrom(...TIMERS).map((timer): PhoneEvent => ({ type: "timer", timer })),
  fc.constantFrom("1", "9", "5", "#").map((key): PhoneEvent => ({ type: "key", key })),
  fc.constantFrom<PhoneEvent>(
    { type: "load" },
    { type: "hangup" },
    { type: "audio-ended" },
    { type: "audio-error" },
    { type: "message", message: { kind: "heartbeat" } },
  ),
  // Call events of another Incident, including every ending type (6.6).
  fc
    .tuple(
      fc.constantFrom<CallInfo["type"]>("call_requested", "acked", "escalated", "unacknowledged", "closed"),
      fc.constantFrom(1, 2),
    )
    .map(([type, tier]) => call(type, "inc-other", tier)),
  // A second call_requested for the followed Incident while Ringing (3.3).
  fc.constantFrom(1, 2).map((tier) => call("call_requested", INCIDENT, tier)),
  // A hello-reply that matches nothing new is not in this list: while Ringing, a hello-reply
  // that names no call, or another call, ends the ring (see join.property.test.ts).
);

describe("Feature: virtual-phone, Property 2: ring lifetime", () => {
  it("keeps ringing through any run of ticks and non-ending events", () => {
    fc.assert(
      fc.property(fc.constantFrom<1 | 2>(1, 2), fc.array(nonEnding, { maxLength: 40 }), (tier, events) => {
        let state = ringing(tier);
        for (const event of events) {
          state = reduce(state, event).state;
          expect(state.screen).toBe("ringing");
          expect(state.incidentId).toBe(INCIDENT);
          expect(state.tier).toBe(tier);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a tick alone never changes the screen of a ringing phone", () => {
    fc.assert(
      fc.property(fc.constantFrom<1 | 2>(1, 2), fc.constantFrom(...TIMERS), (tier, timer) => {
        const before = ringing(tier);
        expect(reduce(before, { type: "timer", timer }).state.screen).toBe("ringing");
      }),
      { numRuns: 100 },
    );
  });

  it("ends on Decline or on a listed event for the followed Incident, after any ticks", () => {
    const enders: Array<[PhoneEvent, string]> = [
      [{ type: "decline" }, "missed"],
      [call("escalated", INCIDENT), "missed"],
      [call("unacknowledged", INCIDENT), "missed"],
      [call("acked", INCIDENT), "result"],
      [call("closed", INCIDENT), "closed"],
    ];
    fc.assert(
      fc.property(
        fc.constantFrom<1 | 2>(1, 2),
        fc.array(nonEnding, { maxLength: 20 }),
        fc.constantFrom(...enders),
        (tier, events, [ender, screen]) => {
          let state = ringing(tier);
          for (const event of events) state = reduce(state, event).state;
          const step = reduce(state, ender);
          expect(step.state.screen).toBe(screen);
          expect(step.commands).toContainEqual({ type: "stop-ring" });
        },
      ),
      { numRuns: 200 },
    );
  });
});
