// Feature: virtual-phone, Property 1: the phone follows at most one Incident and ignores
// Call_Events of every other Incident until it is back in Waiting.
// **Validates: Requirements 3.2, 3.3, 6.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo } from "../../src/messages";
import { initialState, reduce, type PhoneEvent, type PhoneState } from "../../src/phone-machine";

const NUM_RUNS = 100;
const INCIDENTS = ["inc-a", "inc-b", "inc-c"] as const;

const callArb: fc.Arbitrary<CallInfo> = fc.record({
  type: fc.constantFrom("call_requested", "acked", "escalated", "unacknowledged", "closed"),
  incidentId: fc.constantFrom(...INCIDENTS),
  at: fc.constant("2026-11-30T10:00:00.000Z"),
  tier: fc.constantFrom(1 as const, 2 as const),
  name: fc.constant("Sam"),
  role: fc.constant("primary"),
});

const eventArb: fc.Arbitrary<PhoneEvent> = fc.oneof(
  { weight: 6, arbitrary: callArb.map((c): PhoneEvent => ({ type: "message", message: { kind: "call-event", ...c } })) },
  { weight: 2, arbitrary: fc.option(callArb, { nil: undefined }).map(
      (call): PhoneEvent => ({ type: "message", message: { kind: "hello-reply", ...(call ? { call } : {}) } }),
    ) },
  { weight: 1, arbitrary: fc.constant<PhoneEvent>({ type: "message", message: { kind: "heartbeat" } }) },
  { weight: 3, arbitrary: fc.constantFrom<PhoneEvent>(
      { type: "answer", now: 0 },
      { type: "decline" },
      { type: "hangup" },
      { type: "key", key: "1" },
      { type: "key", key: "9" },
      { type: "audio-ended" },
      { type: "audio-error" },
      { type: "timer", timer: "key-wait" },
      { type: "timer", timer: "audio-wait" },
      { type: "timer", timer: "ack-wait" },
      { type: "timer", timer: "closed" },
      { type: "timer", timer: "link" },
    ) },
  { weight: 1, arbitrary: fc.constantFrom("a0", "a1", "k0", "k1").chain((requestId) =>
      fc.constantFrom<PhoneEvent>(
        { type: "message", message: { kind: "ack-result", requestId, result: "acked" } },
        { type: "message", message: { kind: "ack-result", requestId, result: "not_waiting" } },
        { type: "message", message: { kind: "audio-reply", requestId, ok: false } },
        { type: "message", message: { kind: "audio-reply", requestId, ok: true, bytes: new ArrayBuffer(4), mime: "audio/mpeg" } },
      ),
    ) },
);

/** The Incident a call-bearing event refers to, when it is a Call_Event or a hello-reply call. */
function eventIncident(e: PhoneEvent): string | undefined {
  if (e.type !== "message") return undefined;
  if (e.message.kind === "call-event") return e.message.incidentId;
  if (e.message.kind === "hello-reply") return e.message.call?.incidentId;
  return undefined;
}

/** A relay message may only change the link flag besides what the event itself does. */
const withoutLink = (s: PhoneState): Omit<PhoneState, "linkLost"> => {
  const { linkLost: _l, ...rest } = s;
  return rest;
};

describe("Feature: virtual-phone, Property 1", () => {
  it("follows at most one Incident and ignores other Incidents until Waiting", () => {
    fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 60 }), (events) => {
        let state = initialState;
        for (const event of events) {
          const prev = state;
          const step = reduce(prev, event);
          state = step.state;
          const target = eventIncident(event);

          if (prev.screen === "waiting") {
            if (state.screen !== "waiting") {
              // Entering a call: the followed Incident is the one of the event (3.2).
              expect(state.incidentId).toBe(target);
              expect(state.screen).toBe("ringing");
            }
          } else if (prev.screen === "ringing" && event.type === "message" && event.message.kind === "hello-reply") {
            // A hello-reply repairs a missed Call_Event: it may end the ring or switch the
            // followed Incident (join.property.test.ts covers it).
          } else if (state.screen !== "waiting") {
            // Followed Incident never changes without passing through Waiting.
            expect(state.incidentId).toBe(prev.incidentId);
            // A call of another Incident changes nothing (3.3, 6.6).
            if (target !== undefined && target !== prev.incidentId) {
              expect(withoutLink(state)).toEqual(withoutLink(prev));
              expect(step.commands.some((c) => c.type !== "arm" && c.type !== "clear" && c.type !== "post")).toBe(false);
            }
          } else {
            // Back in Waiting: only via the 5 s Closed timer, which forgets the Incident.
            expect(prev.screen).toBe("closed");
            expect(state.incidentId).toBeUndefined();
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
