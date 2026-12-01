// Feature: virtual-phone, Property 4: for all key and audio sequences, the phone sends at most
// one `ack-request` per call, and Replays_Left stays between 0 and 3.
// **Validates: Requirements 4.3, 4.4, 4.5, 6.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo } from "../../src/messages";
import { initialState, MAX_REPLAYS, reduce, type PhoneEvent } from "../../src/phone-machine";

const NUM_RUNS = 100;
const IDS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

const callArb: fc.Arbitrary<CallInfo> = fc.record({
  type: fc.constantFrom("call_requested", "call_requested", "escalated", "acked", "closed"),
  incidentId: fc.constantFrom("inc-a", "inc-a", "inc-b"),
  at: fc.constant("2026-11-30T10:00:00.000Z"),
  tier: fc.constantFrom(1 as const, 2 as const),
  name: fc.constant("Sam"),
  role: fc.constant("primary"),
});

const eventArb: fc.Arbitrary<PhoneEvent> = fc.oneof(
  { weight: 3, arbitrary: callArb.map((c): PhoneEvent => ({ type: "message", message: { kind: "call-event", ...c } })) },
  { weight: 4, arbitrary: fc.constantFrom<PhoneEvent>({ type: "answer", now: 0 }, { type: "decline" }, { type: "hangup" }) },
  { weight: 8, arbitrary: fc.constantFrom("1", "9", "9", "9", "5", "0", "#").map((key): PhoneEvent => ({ type: "key", key })) },
  { weight: 5, arbitrary: fc.constantFrom<PhoneEvent>({ type: "audio-ended" }, { type: "audio-error" }) },
  { weight: 2, arbitrary: fc.constantFrom<PhoneEvent>(
      { type: "timer", timer: "key-wait" },
      { type: "timer", timer: "audio-wait" },
      { type: "timer", timer: "ack-wait" },
      { type: "timer", timer: "closed" },
    ) },
  { weight: 4, arbitrary: fc.constantFrom(...IDS).map((n): PhoneEvent => ({
      type: "message",
      message: { kind: "audio-reply", requestId: `a${n}`, ok: true, bytes: new ArrayBuffer(4), mime: "audio/mpeg" },
    })) },
  { weight: 2, arbitrary: fc.constantFrom(...IDS).chain((n) =>
      fc.constantFrom<PhoneEvent>(
        { type: "message", message: { kind: "ack-result", requestId: `k${n}`, result: "acked" } },
        { type: "message", message: { kind: "ack-result", requestId: `k${n}`, result: "error" } },
      ),
    ) },
);

describe("Feature: virtual-phone, Property 4", () => {
  it("sends at most one ack-request per call and keeps Replays_Left in 0..3", () => {
    fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 80 }), (events) => {
        let state = initialState;
        let acksThisCall = 0;
        for (const event of events) {
          const prev = state;
          const step = reduce(prev, event);
          state = step.state;

          const startedRinging = state.screen === "ringing" && prev.screen !== "ringing";
          if (startedRinging) {
            acksThisCall = 0;
            expect(state.replaysLeft).toBe(MAX_REPLAYS); // 6.3
          }

          acksThisCall += step.commands.filter(
            (c) => c.type === "post" && c.message.kind === "ack-request",
          ).length;
          expect(acksThisCall).toBeLessThanOrEqual(1); // 4.3

          expect(state.replaysLeft).toBeGreaterThanOrEqual(0);
          expect(state.replaysLeft).toBeLessThanOrEqual(MAX_REPLAYS);

          if (!startedRinging) {
            // Replays_Left only goes down, and only by one on a key 9 with replays left.
            expect(state.replaysLeft).toBeLessThanOrEqual(prev.replaysLeft);
            const replayed = step.commands.some((c) => c.type === "replay-audio");
            if (replayed) {
              expect(event).toEqual({ type: "key", key: "9" });
              expect(prev.replaysLeft).toBeGreaterThan(0); // 4.4
              expect(state.replaysLeft).toBe(prev.replaysLeft - 1);
            } else {
              expect(state.replaysLeft).toBe(prev.replaysLeft);
            }
            if (event.type === "key" && event.key === "9" && prev.replaysLeft === 0) {
              expect(step.state).toBe(prev); // 4.5: nothing happens
              expect(step.commands).toEqual([]);
            }
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
