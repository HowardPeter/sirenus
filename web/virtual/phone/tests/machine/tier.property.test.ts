// Feature: virtual-phone, Property 3: a Tier already rung for the followed Incident never rings
// again, and after `unacknowledged` no `call_requested` rings until `closed`.
// **Validates: Requirements 6.2, 6.8, 6.9**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo, Tier } from "../../src/messages";
import { initialState, reduce, type PhoneEvent } from "../../src/phone-machine";

const NUM_RUNS = 100;
const callArb: fc.Arbitrary<CallInfo> = fc.record(
  {
    type: fc.constantFrom("call_requested", "call_requested", "call_requested", "call_requested", "escalated", "escalated", "unacknowledged", "acked", "closed"),
    incidentId: fc.constantFrom("inc-a", "inc-b"),
    at: fc.constant("2026-11-30T10:00:00.000Z"),
    tier: fc.constantFrom<Tier>(1, 2),
    name: fc.constant("Sam"),
    role: fc.constant("primary"),
  },
  { requiredKeys: ["type", "incidentId", "at"] },
);
const eventArb: fc.Arbitrary<PhoneEvent> = fc.oneof(
  { weight: 8, arbitrary: callArb.map((c): PhoneEvent => ({ type: "message", message: { kind: "call-event", ...c } })) },
  { weight: 1, arbitrary: callArb.map((c): PhoneEvent => ({ type: "message", message: { kind: "hello-reply", call: c } })) },
  { weight: 3, arbitrary: fc.constantFrom<PhoneEvent>(
      { type: "answer", now: 0 },
      { type: "decline" },
      { type: "decline" },
      { type: "decline" },
      { type: "hangup" },
      { type: "key", key: "1" },
      { type: "timer", timer: "closed" },
      { type: "timer", timer: "key-wait" },
      { type: "timer", timer: "ack-wait" },
    ) },
);

describe("Feature: virtual-phone, Property 3", () => {
  it("never rings a rung Tier again and never rings after unacknowledged until closed", () => {
    let ringsAfterMissed = 0;
    fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 80 }), (events) => {
        let state = initialState;
        let rung: Tier[] = [];
        let sawUnack = false;
        for (const event of events) {
          const prev = state;
          state = reduce(prev, event).state;
          if (
            (prev.screen === "waiting" && state.screen === "ringing") ||
            // A hello-reply while Ringing may follow a new Incident (6.6): its Tiers start over.
            (prev.screen === "ringing" && state.screen === "ringing" && state.incidentId !== prev.incidentId)
          ) {
            rung = [state.tier ?? 1];
            sawUnack = false;
          } else if (prev.screen !== "ringing" && state.screen === "ringing") {
            // A ring that continues an Incident already followed (6.2).
            const tier = state.tier ?? 1;
            ringsAfterMissed++;
            expect(prev.screen).toBe("missed");
            expect(rung).not.toContain(tier);
            expect(sawUnack).toBe(false); // 6.9
            rung.push(tier);
          }
          if (
            event.type === "message" &&
            event.message.kind === "call-event" &&
            event.message.type === "unacknowledged" &&
            prev.screen !== "waiting" &&
            event.message.incidentId === prev.incidentId
          ) {
            sawUnack = true;
          }
          if (state.screen === "waiting") {
            rung = [];
            sawUnack = false;
          }
          // The state itself never lists a Tier twice.
          expect(new Set(state.ringedTiers).size).toBe(state.ringedTiers.length);
          // After unacknowledged on a Missed phone, the flag holds until the Incident is forgotten (6.8, 6.9).
          if (sawUnack && prev.screen === "missed" && state.screen !== "waiting" && state.screen !== "closed") {
            expect(state.screen).not.toBe("ringing");
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
    expect(ringsAfterMissed).toBeGreaterThan(0);
  });

  it("rings the next Tier after a Missed first Tier, then not after unacknowledged", () => {
    const call = (type: CallInfo["type"], tier?: Tier): PhoneEvent => ({
      type: "message",
      message: { kind: "call-event", type, incidentId: "inc-a", at: "2026-11-30T10:00:00.000Z", ...(tier ? { tier } : {}) },
    });
    let s = reduce(initialState, call("call_requested", 1)).state;
    s = reduce(s, { type: "decline" }).state;
    expect(reduce(s, call("call_requested", 1)).state.screen).toBe("missed");
    s = reduce(s, call("call_requested", 2)).state;
    expect(s.screen).toBe("ringing");
    s = reduce(s, { type: "decline" }).state;
    s = reduce(s, call("unacknowledged")).state;
    expect(reduce(s, call("call_requested", 2)).state.screen).toBe("missed");
    expect(s.unacknowledged).toBe(true);
  });
});
