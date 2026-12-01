// Feature: virtual-phone, Property 8: for all `ack-result` values and for `acked` Call_Events,
// the screen shows the matching line, with "You pressed 1." only when this phone sent key 1.
// **Validates: Requirements 5.1, 5.2, 5.3, 5.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ACK_RESULTS, type AckResult, type CallInfo } from "../../src/messages";
import {
  initialState,
  reduce,
  type PhoneEvent,
  type PhoneState,
  type ResultKind,
} from "../../src/phone-machine";

const NUM_RUNS = 100;

function run(state: PhoneState, events: readonly PhoneEvent[]): PhoneState {
  return events.reduce((s, e) => reduce(s, e).state, state);
}

const call = (type: CallInfo["type"], incidentId: string, tier: 1 | 2 = 1): PhoneEvent => ({
  type: "message",
  message: { kind: "call-event", type, incidentId, at: "2026-11-30T10:00:00.000Z", tier },
});

const EXPECTED: Record<AckResult, { result: ResultKind; pressedOne: boolean }> = {
  acked: { result: "acknowledged", pressedOne: true },
  already_acked: { result: "acknowledged", pressedOne: true },
  not_waiting: { result: "too_late", pressedOne: false },
  error: { result: "ack_error", pressedOne: false },
};

const incidentArb = fc.constantFrom("inc-a", "inc-b");
const tierArb = fc.constantFrom(1 as const, 2 as const);
const keyArb = fc.constantFrom("5", "0", "#", "9");

/** Ringing -> In_Call, optionally with audio arrived and some stray keys. */
function inCall(incidentId: string, tier: 1 | 2, audioOk: boolean | undefined, strays: string[]) {
  let s = run(initialState, [call("call_requested", incidentId, tier), { type: "answer", now: 1 }]);
  if (audioOk !== undefined) {
    s = run(s, [
      {
        type: "message",
        message: audioOk
          ? { kind: "audio-reply", requestId: s.audioRequestId ?? "", ok: true, bytes: new ArrayBuffer(2), mime: "audio/mpeg" }
          : { kind: "audio-reply", requestId: s.audioRequestId ?? "", ok: false },
      },
    ]);
  }
  return run(s, strays.map((key): PhoneEvent => ({ type: "key", key })));
}

describe("Feature: virtual-phone, Property 8", () => {
  it("ack-result after this phone's key 1 shows the matching line; 'You pressed 1.' only for acked/already_acked (5.1, 5.2, 5.3)", () => {
    fc.assert(
      fc.property(
        incidentArb,
        tierArb,
        fc.option(fc.boolean(), { nil: undefined }),
        fc.array(keyArb.filter((k) => k !== "9"), { maxLength: 3 }),
        fc.constantFrom(...ACK_RESULTS),
        (inc, tier, audioOk, strays, result) => {
          const s = inCall(inc, tier, audioOk, strays);
          expect(s.screen).toBe("in_call");
          const pressed = reduce(s, { type: "key", key: "1" }).state;
          expect(pressed.ackSent).toBe(true);
          expect(pressed.pressedOne).toBe(false); // not before a result
          const after = reduce(pressed, {
            type: "message",
            message: { kind: "ack-result", requestId: pressed.ackRequestId ?? "", result },
          }).state;
          expect(after.screen).toBe("result");
          expect(after.result).toBe(EXPECTED[result].result);
          expect(after.pressedOne).toBe(EXPECTED[result].pressedOne);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("no ack-result within the 10 s ack wait shows 'could not acknowledge' without 'You pressed 1.' (5.4)", () => {
    fc.assert(
      fc.property(incidentArb, tierArb, (inc, tier) => {
        const pressed = reduce(inCall(inc, tier, undefined, []), { type: "key", key: "1" }).state;
        const after = reduce(pressed, { type: "timer", timer: "ack-wait" }).state;
        expect(after.screen).toBe("result");
        expect(after.result).toBe("ack_error");
        expect(after.pressedOne).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("an acked Call_Event with no key 1 from this phone shows acknowledged without 'You pressed 1.' (5.5)", () => {
    fc.assert(
      fc.property(
        incidentArb,
        tierArb,
        fc.boolean(),
        fc.option(fc.boolean(), { nil: undefined }),
        (inc, tier, answered, audioOk) => {
          const s = answered
            ? inCall(inc, tier, audioOk, [])
            : run(initialState, [call("call_requested", inc, tier)]);
          const step = reduce(s, call("acked", inc, tier));
          expect(step.state.screen).toBe("result");
          expect(step.state.result).toBe("acknowledged");
          expect(step.state.pressedOne).toBe(false);
          expect(step.commands.some((c) => c.type === "stop-ring" || c.type === "stop-audio")).toBe(true);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("an ack-result for another request id changes nothing (5.4)", () => {
    fc.assert(
      fc.property(incidentArb, fc.constantFrom(...ACK_RESULTS), (inc, result) => {
        const pressed = reduce(inCall(inc, 1, undefined, []), { type: "key", key: "1" }).state;
        const after = reduce(pressed, {
          type: "message",
          message: { kind: "ack-result", requestId: "stale", result },
        }).state;
        expect(after).toEqual(pressed);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("for any event sequence, pressedOne implies key 1 was sent and the result is acknowledged", () => {
    const eventArb: fc.Arbitrary<PhoneEvent> = fc.oneof(
      fc.constantFrom(
        call("call_requested", "inc-a", 1),
        call("call_requested", "inc-a", 2),
        call("acked", "inc-a"),
        call("escalated", "inc-a"),
        call("closed", "inc-a"),
      ),
      fc.constantFrom<PhoneEvent>(
        { type: "answer", now: 0 },
        { type: "key", key: "1" },
        { type: "key", key: "9" },
        { type: "hangup" },
        { type: "decline" },
        { type: "audio-ended" },
        { type: "timer", timer: "ack-wait" },
        { type: "timer", timer: "closed" },
      ),
      fc.tuple(fc.constantFrom(0, 1, 2, 3), fc.constantFrom(...ACK_RESULTS)).map(
        ([n, result]): PhoneEvent => ({
          type: "message",
          message: { kind: "ack-result", requestId: `k${n}`, result },
        }),
      ),
    );
    fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 30 }), (events) => {
        let s = initialState;
        for (const e of events) {
          s = reduce(s, e).state;
          if (s.pressedOne) {
            expect(s.ackSent).toBe(true);
            expect(s.result).toBe("acknowledged");
          }
          if (s.screen === "result" && s.result === "acknowledged" && !s.ackSent) {
            expect(s.pressedOne).toBe(false);
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("ack error does not end the Incident for the phone (6.2)", () => {
  const ackAs = (result: AckResult): PhoneState => {
    const pressed = reduce(inCall("inc-a", 1, true, []), { type: "key", key: "1" }).state;
    return reduce(pressed, {
      type: "message",
      message: { kind: "ack-result", requestId: pressed.ackRequestId ?? "", result },
    }).state;
  };

  it("after ack_error, the tier 2 call of the same Incident rings", () => {
    const s = run(ackAs("error"), [call("escalated", "inc-a", 1), call("call_requested", "inc-a", 2)]);
    expect(s.screen).toBe("ringing");
    expect(s.tier).toBe(2);
    expect(s.ackSent).toBe(false);
  });

  it("after ack_error, tier 1 does not ring twice", () => {
    expect(run(ackAs("error"), [call("call_requested", "inc-a", 1)]).screen).toBe("result");
  });

  it("an acknowledged or too-late result never rings again", () => {
    for (const r of ["acked", "not_waiting"] as const) {
      expect(run(ackAs(r), [call("call_requested", "inc-a", 2)]).screen).toBe("result");
    }
  });
});
